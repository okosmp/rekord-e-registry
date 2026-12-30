#!/usr/bin/env node
// Restore visibility of hidden photos whose attribution is confirmed by a
// visually readable plate matching the card. Dry-run by default. --apply writes
// changes with a VACUUM INTO backup, checksum manifest, JSONL log and exact
// rollback (restores hidden/hidden_reason and car_id if it changed).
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
const FIXES_PATH = resolve(getArg('--fixes') || join(ROOT, 'data', 'photo-visibility-fixes.json'));
const REPORT = getArg('--report');
const APPLY = hasFlag('--apply');
const ROLLBACK = hasFlag('--rollback');
const BATCH = 'photo-visibility-fixes';
const BACKUP_DIR = resolve(getArg('--backup-dir') || join(dirname(DB_PATH), 'backups'));
const LOG_PATH = resolve(getArg('--log') || join(ROOT, 'data', 'photo-visibility-fixes-log.jsonl'));

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }
const md5File = (p) => createHash('md5').update(readFileSync(p)).digest('hex');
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
  if (mf.version !== 1 || mf.batch !== BATCH) fail('unsupported manifest');
  if (!existsSync(mf.backupFile)) fail('backup not found: ' + mf.backupFile);
  if (md5File(mf.backupFile) !== mf.backupMd5) fail('backup checksum mismatch');
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 30000;');
  const before = stateFingerprint(db);
  const restored = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const o of mf.originals) {
      const cur = db.prepare('SELECT id, hidden FROM photos WHERE id = ?').get(o.photo_id);
      if (!cur) throw new Error('photo not found during rollback: ' + o.photo_id);
      if (Number(cur.hidden || 0) !== 0) throw new Error('photo ' + o.photo_id + ' is already hidden; refusing rollback');
      const res = db.prepare(
        'UPDATE photos SET hidden = ?, hidden_reason = ? WHERE id = ?'
      ).run(o.original.hidden, o.original.hidden_reason, o.photo_id);
      if (res.changes !== 1) throw new Error('rollback update failed for photo ' + o.photo_id);
      restored.push({ photo_id: o.photo_id, hidden: o.original.hidden });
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
  appendFileSync(LOG_PATH, JSON.stringify({ action: 'rollback_visibility', at: rb.at, restored: restored.length }) + '\n');
  if (REPORT) writeFileSync(resolve(REPORT), JSON.stringify(rb, null, 2));
  console.log('rollback done. restored hidden photos:', restored.length, 'fingerprint:', after.slice(0, 16));
  process.exit(0);
}

if (!existsSync(FIXES_PATH)) fail('fixes file not found: ' + FIXES_PATH);
const fixes = JSON.parse(readFileSync(FIXES_PATH, 'utf8'));
const unhides = Array.isArray(fixes.unhides) ? fixes.unhides : [];
if (!unhides.length) fail('no unhides in fixes file');
const seen = new Set();
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');
const beforeFp = stateFingerprint(db);
const hiddenBefore = db.prepare('SELECT COUNT(*) c FROM photos WHERE COALESCE(hidden,0)=1').get().c;
const ops = [];
for (const u of unhides) {
  if (seen.has(u.photo_id)) fail('duplicate photo_id in fixes: ' + u.photo_id);
  seen.add(u.photo_id);
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(u.photo_id);
  if (!p) fail('photo not found: ' + u.photo_id);
  if (!u.reason) fail('missing reason for photo ' + u.photo_id);
  if (!u.evidence) fail('missing evidence for photo ' + u.photo_id);
  if (Number(p.disputed || 0) !== 0) fail('photo ' + u.photo_id + ' is disputed; refusing to unhide without explicit resolution');
  if (Number(p.hidden || 0) === 0) {
    ops.push({ status: 'already_applied', photo_id: p.id, url: p.url });
    continue;
  }
  const car = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(p.car_id);
  ops.push({
    type: 'unhide_photo', status: 'pending', photo_id: p.id, url: p.url,
    car_id: p.car_id, registry_no: car ? car.registry_no : null,
    reason: u.reason, evidence: u.evidence,
    original: { hidden: p.hidden, hidden_reason: p.hidden_reason ?? null },
  });
}
const pending = ops.filter(o => o.status === 'pending');
if (!APPLY) {
  console.log('DRY RUN: no changes made.');
  console.log('db:', DB_PATH, 'pending unhides:', pending.length, 'already applied:', ops.length - pending.length);
  for (const o of pending) console.log(`  #${o.photo_id} ${o.registry_no} | ${o.reason}`);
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
  version: 1, batch: BATCH, createdAt: new Date().toISOString(), dbPath: DB_PATH,
  backupFile, backupMd5,
  hiddenBefore, stateFingerprintBefore: beforeFp,
  fixesPath: FIXES_PATH,
  originals: pending.map(o => ({ photo_id: o.photo_id, url: o.url, car_id: o.car_id, original: o.original })),
};
writeFileSync(manifestFile, JSON.stringify(mf, null, 2), { flag: 'wx' });
db.exec('BEGIN IMMEDIATE');
try {
  const stmt = db.prepare('UPDATE photos SET hidden = 0, hidden_reason = NULL WHERE id = ? AND car_id = ? AND COALESCE(hidden,0) = 1');
  for (const o of pending) {
    const res = stmt.run(o.photo_id, o.car_id);
    if (res.changes !== 1) throw new Error('update failed for photo ' + o.photo_id);
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  fail('apply failed: ' + e.message);
}
const afterFp = stateFingerprint(db);
const hiddenAfter = db.prepare('SELECT COUNT(*) c FROM photos WHERE COALESCE(hidden,0)=1').get().c;
if (hiddenAfter !== hiddenBefore - pending.length) fail('hidden count check failed: ' + hiddenBefore + ' -> ' + hiddenAfter);
const now = new Date().toISOString();
for (const o of pending) {
  appendFileSync(LOG_PATH, JSON.stringify({
    action: 'unhide_photo', at: now, batch: BATCH, photo_id: o.photo_id, url: o.url,
    car_id: o.car_id, reason: o.reason, evidence: o.evidence,
  }) + '\n');
}
appendFileSync(LOG_PATH, JSON.stringify({ action: 'apply_visibility_fixes', at: now, batch: BATCH, unhidden: pending.length, manifestFile, backupMd5 }) + '\n');
const rep = {
  batch: BATCH, appliedAt: now, dbPath: DB_PATH, fixesPath: FIXES_PATH, manifestFile, backupFile, backupMd5,
  fingerprintBefore: beforeFp, fingerprintAfter: afterFp,
  summary: { hiddenBefore, hiddenAfter, unhidden: pending.length, alreadyApplied: ops.length - pending.length },
  operations: ops,
};
if (REPORT) writeFileSync(resolve(REPORT), JSON.stringify(rep, null, 2));
db.close();
console.log('apply done. unhidden:', pending.length, 'hidden:', hiddenBefore, '->', hiddenAfter);
console.log('backup:', backupFile);
console.log('manifest:', manifestFile);
