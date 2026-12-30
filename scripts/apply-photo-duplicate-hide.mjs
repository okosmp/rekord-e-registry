#!/usr/bin/env node
// Hide exact duplicate photos (hidden=1) with backup, manifest, JSONL log and rollback.
// Dry-run by default. --apply required.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name) => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
const hasFlag = (f) => args.includes(f);
const DB_PATH = resolve(getArg('--db') || join(ROOT, 'data', 'rekord.db'));
const FIXES_PATH = resolve(getArg('--fixes') || join(ROOT, 'data', 'photo-duplicate-hide.json'));
const REPORT = getArg('--report');
const APPLY = hasFlag('--apply');
const ROLLBACK = hasFlag('--rollback');
const BATCH = 'photo-duplicate-hide';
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
      const cur = db.prepare('SELECT id, hidden, hidden_reason FROM photos WHERE id = ?').get(o.photo_id);
      if (!cur) throw new Error('photo not found during rollback: ' + o.photo_id);
      const res = db.prepare(
        'UPDATE photos SET hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ?, disputed_at = ? WHERE id = ?'
      ).run(o.original.hidden ?? 0, o.original.hidden_reason ?? null, o.original.disputed ?? 0, o.original.disputed_reason ?? null, o.original.disputed_at ?? null, o.photo_id);
      if (res.changes !== 1) throw new Error('rollback update failed for photo ' + o.photo_id);
      restored.push({ photo_id: o.photo_id });
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    fail('rollback failed: ' + e.message);
  }
  const after = stateFingerprint(db);
  const rb = { type: 'rollback', at: new Date().toISOString(), dbPath: DB_PATH, manifestFile: mfPath, restoredCount: restored.length, fingerprintBefore: before, fingerprintAfter: after };
  db.close();
  appendFileSync(LOG_PATH, JSON.stringify({ action: 'rollback_duplicate_hide', at: rb.at, restored: restored.length }) + '\n');
  if (REPORT) writeFileSync(resolve(REPORT), JSON.stringify(rb, null, 2));
  console.log('rollback done. restored photos:', restored.length);
  process.exit(0);
}

if (!existsSync(FIXES_PATH)) fail('fixes file not found: ' + FIXES_PATH);
const fixes = JSON.parse(readFileSync(FIXES_PATH, 'utf8'));
const hides = Array.isArray(fixes.hides) ? fixes.hides : [];
if (!hides.length) fail('no hides in fixes file');
const seen = new Set();
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');
const beforeFp = stateFingerprint(db);
const photosBefore = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
const ops = [];
const curHidden = new Map(db.prepare('SELECT id, hidden FROM photos').all().map(r => [r.id, r.hidden]));
for (const h of hides) {
  if (seen.has(h.photo_id)) fail('duplicate photo_id in fixes: ' + h.photo_id);
  seen.add(h.photo_id);
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(h.photo_id);
  if (!p) fail('photo not found: ' + h.photo_id);
  if (!h.reason) fail('missing reason for photo ' + h.photo_id);
  if (!h.evidence) fail('missing evidence for photo ' + h.photo_id);
  if (Number(p.hidden || 0) === 1) {
    ops.push({ status: 'already_applied', photo_id: p.id });
    continue;
  }
  curHidden.set(h.photo_id, 1);
  ops.push({
    type: 'hide_duplicate_photo', status: 'pending', photo_id: p.id, url: p.url, car_id: p.car_id,
    duplicate_of: h.duplicate_of ?? null, reason: h.reason, evidence: h.evidence,
    original: {
      hidden: p.hidden ?? 0, hidden_reason: p.hidden_reason ?? null,
      disputed: p.disputed ?? 0, disputed_reason: p.disputed_reason ?? null, disputed_at: p.disputed_at ?? null,
      car_id: p.car_id,
    },
  });
}
const pending = ops.filter(o => o.status === 'pending');
if (!APPLY) {
  console.log('DRY RUN: no changes made.');
  console.log('db:', DB_PATH, 'pending hides:', pending.length, 'already applied:', ops.length - pending.length);
  for (const o of pending) console.log(`  #${o.photo_id} car ${o.car_id} | ${o.reason}`);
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
  originals: pending.map(o => ({
    photo_id: o.photo_id, url: o.url, car_id: o.car_id, duplicate_of: o.duplicate_of,
    reason: o.reason, original: o.original,
  })),
};
writeFileSync(manifestFile, JSON.stringify(mf, null, 2), { flag: 'wx' });
db.exec('BEGIN IMMEDIATE');
try {
  const stmt = db.prepare('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = ? AND COALESCE(hidden,0)=0');
  for (const o of pending) {
    const hr = o.duplicate_of ? `${o.reason} (duplicate of photo #${o.duplicate_of})` : o.reason;
    const res = stmt.run(hr, o.photo_id);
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
    action: 'hide_duplicate_photo', at: now, batch: BATCH, photo_id: o.photo_id, url: o.url,
    car_id: o.car_id, duplicate_of: o.duplicate_of, reason: o.reason, evidence: o.evidence,
  }) + '\n');
}
appendFileSync(LOG_PATH, JSON.stringify({ action: 'apply_duplicate_hide', at: now, batch: BATCH, hidden: pending.length, manifestFile }) + '\n');
const rep = {
  batch: BATCH, appliedAt: now, dbPath: DB_PATH, fixesPath: FIXES_PATH, manifestFile, backupFile, backupMd5,
  fingerprintBefore: beforeFp, fingerprintAfter: afterFp,
  summary: { photosBefore, photosAfter, hidden: pending.length, alreadyApplied: ops.length - pending.length },
  operations: ops,
};
if (REPORT) writeFileSync(resolve(REPORT), JSON.stringify(rep, null, 2));
db.close();
console.log('apply done. hidden:', pending.length, 'photos:', photosBefore, '->', photosAfter);
console.log('backup:', backupFile);
console.log('manifest:', manifestFile);
