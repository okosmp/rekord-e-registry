#!/usr/bin/env node
// Apply explicit, evidence-backed photo ownership fixes (moves/swaps) with a
// VACUUM INTO backup, checksum manifest, JSONL log and exact rollback.
// Dry-run by default. --apply required. Only moves rows: no deletes, no hides.
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const hasFlag = (f) => args.includes(f);
const DB_PATH = resolve(getArg('--db') || join(ROOT, 'data', 'rekord.db'));
const FIXES_PATH = resolve(getArg('--fixes') || join(ROOT, 'data', 'photo-attribution-fixes.json'));
const REPORT = getArg('--report');
const APPLY = hasFlag('--apply');
const ROLLBACK = hasFlag('--rollback');
const BATCH = 'photo-attribution-fixes';
const BACKUP_DIR = resolve(getArg('--backup-dir') || join(dirname(DB_PATH), 'backups'));
const LOG_PATH = resolve(getArg('--log') || join(ROOT, 'data', 'photo-attribution-fixes-log.jsonl'));

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }
const md5File = (p) => createHash('md5').update(readFileSync(p)).digest('hex');
const sha = (s) => createHash('sha256').update(s).digest('hex');
function stateFingerprint(db) {
  const h = createHash('sha256');
  for (const table of ['cars', 'photos']) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
    h.update(table + '\n');
    for (const r of rows) h.update(JSON.stringify(r) + '\n');
  }
  return h.digest('hex');
}
if (!existsSync(DB_PATH)) fail('db not found: ' + DB_PATH);

if (ROLLBACK) {
  const mfPath = resolve(getArg('--rollback'));
  if (!existsSync(mfPath)) fail('manifest not found: ' + mfPath);
  const mf = JSON.parse(readFileSync(mfPath, 'utf8'));
  if (mf.version !== 2 || mf.batch !== BATCH) fail('unsupported manifest');
  if (!existsSync(mf.backupFile)) fail('backup not found: ' + mf.backupFile);
  if (md5File(mf.backupFile) !== mf.backupMd5) fail('backup checksum mismatch');
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 30000;');
  const before = stateFingerprint(db);
  const restored = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const o of mf.originals) {
      const cur = db.prepare('SELECT id, car_id FROM photos WHERE id = ?').get(o.photo_id);
      if (!cur) throw new Error('photo not found during rollback: ' + o.photo_id);
      const res = db.prepare(
        'UPDATE photos SET car_id = ?, hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ?, disputed_at = ? WHERE id = ?'
      ).run(o.original.car_id, o.original.hidden ?? 0, o.original.hidden_reason ?? null, o.original.disputed, o.original.disputed_reason, o.original.disputed_at, o.photo_id);
      if (res.changes !== 1) throw new Error('rollback update failed for photo ' + o.photo_id);
      restored.push({ photo_id: o.photo_id, car_id: o.original.car_id });
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    fail('rollback failed: ' + e.message);
  }
  const after = stateFingerprint(db);
  const rb = {
    type: 'rollback', at: new Date().toISOString(), dbPath: DB_PATH, manifestFile: mfPath,
    photosBefore: db.prepare('SELECT COUNT(*) c FROM photos').get().c,
    restoredCount: restored.length, fingerprintBefore: before, fingerprintAfter: after,
    operations: restored,
  };
  db.close();
  appendFileSync(LOG_PATH, JSON.stringify({ action: 'rollback_fixes', at: rb.at, restored: restored.length }) + '\n');
  if (REPORT) writeFileSync(resolve(REPORT), JSON.stringify(rb, null, 2));
  console.log('rollback done. restored photos:', restored.length, 'fingerprint:', after.slice(0, 16));
  process.exit(0);
}

if (!existsSync(FIXES_PATH)) fail('fixes file not found: ' + FIXES_PATH);
const fixes = JSON.parse(readFileSync(FIXES_PATH, 'utf8'));
const moves = Array.isArray(fixes.moves) ? fixes.moves : [];
if (!moves.length) fail('no moves in fixes file');
const seen = new Set();
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');
const beforeFp = stateFingerprint(db);
const photosBefore = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
const ops = [];
const curCar = new Map(db.prepare('SELECT id, car_id FROM photos').all().map(r => [r.id, r.car_id]));
for (const m of moves) {
  if (seen.has(m.photo_id)) fail('duplicate photo_id in fixes: ' + m.photo_id);
  seen.add(m.photo_id);
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(m.photo_id);
  if (!p) fail('photo not found: ' + m.photo_id);
  const fromCar = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(m.from_car);
  const toCar = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(m.to_car);
  if (!fromCar || !toCar) fail('car not found for photo ' + m.photo_id);
  if (m.from_car === m.to_car) fail('same car for photo ' + m.photo_id);
  if (p.car_id === m.to_car && curCar.get(m.photo_id) !== m.from_car) {
    ops.push({ status: 'already_applied', photo_id: p.id });
    continue;
  }
  if (p.car_id !== m.from_car) fail(`photo ${m.photo_id} is in ${p.car_id}, expected ${m.from_car}`);
  if (!m.reason) fail('missing reason for photo ' + m.photo_id);
  if (!m.evidence) fail('missing evidence for photo ' + m.photo_id);
  curCar.set(m.photo_id, m.to_car);
  ops.push({
    type: 'move_photo', status: 'pending', photo_id: p.id, url: p.url,
    from_car_id: fromCar.id, from_registry_no: fromCar.registry_no,
    to_car_id: toCar.id, to_registry_no: toCar.registry_no,
    reason: m.reason, evidence: m.evidence, unhide: !!m.unhide,
    original: {
      car_id: p.car_id, hidden: p.hidden ?? 0, hidden_reason: p.hidden_reason ?? null,
      disputed: p.disputed ?? 0, disputed_reason: p.disputed_reason ?? null, disputed_at: p.disputed_at ?? null,
    },
  });
}
const pending = ops.filter(o => o.status === 'pending');
if (!APPLY) {
  console.log('DRY RUN: no changes made.');
  console.log('db:', DB_PATH, 'pending moves:', pending.length, 'already applied:', ops.length - pending.length);
  for (const o of pending) console.log(`  #${o.photo_id} ${o.from_registry_no} -> ${o.to_registry_no} | ${o.reason}`);
  db.close();
  process.exit(0);
}
if (!pending.length) {
  console.log('ALREADY APPLIED: nothing to do (no changes made).');
  db.close();
  process.exit(0);
}
mkdirSync(BACKUP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
const backupFile = join(BACKUP_DIR, `${BATCH}-${stamp}-${randomUUID().slice(0, 8)}.db`);
const manifestFile = backupFile.replace(/\.db$/, '-manifest.json');
db.exec(`VACUUM INTO '${backupFile.replace(/'/g, "''")}'`);
const backupMd5 = md5File(backupFile);
const mf = {
  version: 2, batch: BATCH, createdAt: new Date().toISOString(), dbPath: DB_PATH,
  backupFile, backupMd5, photosBefore, stateFingerprintBefore: beforeFp,
  fixesPath: FIXES_PATH,
  originals: pending.map(o => ({ photo_id: o.photo_id, url: o.url, old_car_id: o.from_car_id, target_car_id: o.to_car_id, original: o.original })),
  inserts: [],
};
writeFileSync(manifestFile, JSON.stringify(mf, null, 2), { flag: 'wx' });
db.exec('BEGIN IMMEDIATE');
try {
  const stmtKeep = db.prepare(
    "UPDATE photos SET car_id = ?, disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE id = ? AND car_id = ?"
  );
  const stmtUnhide = db.prepare(
    "UPDATE photos SET car_id = ?, hidden = 0, hidden_reason = NULL, disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE id = ? AND car_id = ?"
  );
  for (const o of pending) {
    const stmt = o.unhide ? stmtUnhide : stmtKeep;
    const res = stmt.run(o.to_car_id, o.photo_id, o.from_car_id);
    if (res.changes !== 1) throw new Error('update failed for photo ' + o.photo_id);
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  fail('apply failed: ' + e.message);
}
const afterFp = stateFingerprint(db);
const photosAfter = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
const now = new Date().toISOString();
for (const o of pending) {
  appendFileSync(LOG_PATH, JSON.stringify({
    action: 'move_photo', at: now, batch: BATCH, photo_id: o.photo_id, url: o.url,
    from_car_id: o.from_car_id, to_car_id: o.to_car_id, reason: o.reason, evidence: o.evidence, unhide: o.unhide,
  }) + '\n');
}
appendFileSync(LOG_PATH, JSON.stringify({ action: 'apply_fixes', at: now, batch: BATCH, moved: pending.length, manifestFile, backupMd5 }) + '\n');
const rep = {
  batch: BATCH, appliedAt: now, dbPath: DB_PATH, fixesPath: FIXES_PATH, manifestFile, backupFile, backupMd5,
  fingerprintBefore: beforeFp, fingerprintAfter: afterFp,
  summary: { photosBefore, photosAfter, moved: pending.length, alreadyApplied: ops.length - pending.length },
  operations: ops,
};
if (REPORT) writeFileSync(resolve(REPORT), JSON.stringify(rep, null, 2));
db.close();
console.log('apply done. moved:', pending.length, 'photos:', photosBefore, '->', photosAfter);
console.log('backup:', backupFile);
console.log('manifest:', manifestFile);
