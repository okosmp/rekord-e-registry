#!/usr/bin/env node
// Безопасное исправление фотографий RE-1984-143 и RE-1984-323.
// По умолчанию dry-run. Применение только с --apply.
// Откат: --rollback
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const APPLY = args.includes('--apply');
const ROLLBACK = args.includes('--rollback');
const DRY = !APPLY && !ROLLBACK;
const DB_PATH = resolve(getArg('--db') || join(ROOT, 'data', 'rekord.db'));
const BATCH = 'pair-recovery-20261229';

const RED = 'c1ba98c4-1bf0-468b-8a32-93cee6da8cf2';
const BLUE = 'ad38b3aa-5b01-4952-8d7c-b93431a00626';
const CAR_REG = { [RED]: 'RE-1984-143', [BLUE]: 'RE-1984-323' };

// Ожидаемая привязка фото -> карточка. Не выводим карточку из номера photo_id.
const PHOTO_EXPECTED_CAR = new Map([
  [40613, RED], [40614, RED], [41526, BLUE], [41527, BLUE],
  [40615, RED], [40616, RED], [40617, RED], [40618, RED],
  [41524, BLUE], [41525, BLUE], [41528, BLUE], [41529, BLUE],
]);

// Надёжные дубликаты: скрыть. Формат: [photoId, twinId, carId, registryNo]
const HIDE = [
  [40613, 41522, RED, 'RE-1984-143'],
  [40614, 41523, RED, 'RE-1984-143'],
  [41526, 40611, BLUE, 'RE-1984-323'],
  [41527, 40612, BLUE, 'RE-1984-323'],
];

// Ненадёжные пары: пометить спорными, не скрывать.
const DISPUTE = [40615, 40616, 40617, 40618, 41524, 41525, 41528, 41529];

const PAIRS = [
  [40611, 41526], [40612, 41527], [40613, 41522], [40614, 41523],
  [40615, 41528], [40616, 41525], [40617, 41524], [40618, 41529],
];

// Ожидаемая привязка и для «оставляемых» фото (для проверки близнецов).
const TWIN_EXPECTED_CAR = new Map([
  [40611, RED], [40612, RED], [41522, BLUE], [41523, BLUE],
]);

function hammingHex(a, b) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x > 0n) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

const db = DRY ? new DatabaseSync(DB_PATH, { readOnly: true }) : new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }

// Проверки схемы
for (const col of (ROLLBACK ? ['hidden', 'hidden_reason', 'disputed', 'disputed_reason', 'disputed_at'] : ['hidden', 'hidden_reason', 'disputed', 'disputed_reason', 'disputed_at', 'phash'])) {
  const cols = db.prepare('PRAGMA table_info(photos)').all().map(c => c.name);
  if (!cols.includes(col)) fail('missing column photos.' + col);
}
for (const col of ['id', 'registry_no']) {
  const cols = db.prepare('PRAGMA table_info(cars)').all().map(c => c.name);
  if (!cols.includes(col)) fail('missing column cars.' + col);
}

// Проверки существования карточек
if (!ROLLBACK) {
  for (const id of [RED, BLUE]) {
    const row = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(id);
    if (!row) fail('car not found: ' + id);
  }
}

// Rollback is deliberately independent of current photo ownership and pHash:
// photos may have been legitimately moved or their files/hashes refreshed since apply.
const photoById = new Map(db.prepare('SELECT * FROM photos').all().map(r => [r.id, r]));
const allChanged = [...HIDE.map(x => x[0]), ...DISPUTE];

if (!ROLLBACK) {
  for (const [a, b] of PAIRS) {
    const pa = photoById.get(a);
    const pb = photoById.get(b);
    if (!pa || !pb) fail('pair photo missing: ' + a + ' / ' + b);
    if (!pa.phash || !pb.phash) fail('phash missing for ' + a + ' or ' + b);
    if (pa.phash !== pb.phash || hammingHex(pa.phash, pb.phash) !== 0) {
      fail('phash mismatch for pair ' + a + ' / ' + b);
    }
  }

  for (const [pid, expectedCar] of PHOTO_EXPECTED_CAR) {
    const p = photoById.get(pid);
    if (!p) fail('photo not found: ' + pid);
    if (p.car_id !== expectedCar) fail('wrong binding: photo ' + pid + ' is in ' + p.car_id + ', expected ' + expectedCar);
  }
  for (const [pid, twin] of HIDE.map(x => [x[0], x[1]])) {
    const tw = photoById.get(twin);
    if (!tw) fail('twin photo not found: ' + twin);
    const expectedTwinCar = TWIN_EXPECTED_CAR.get(twin);
    if (expectedTwinCar && tw.car_id !== expectedTwinCar) {
      fail('wrong binding: twin photo ' + twin + ' is in ' + tw.car_id + ', expected ' + expectedTwinCar);
    }
  }

  for (const pid of allChanged) {
    if (!photoById.has(pid)) fail('photo not found: ' + pid);
  }

  // Отказ если операция уже применена или фото уже скрыто/спорно.
  for (const [pid] of HIDE) {
    const p = photoById.get(pid);
    if (p.hidden === 1 && String(p.hidden_reason || '').startsWith(BATCH)) {
      fail('already applied (hidden): ' + pid);
    }
    if (p.hidden === 1) fail('photo already hidden: ' + pid);
  }
  for (const pid of DISPUTE) {
    const p = photoById.get(pid);
    if (p.disputed === 1 && String(p.disputed_reason || '').startsWith(BATCH)) {
      fail('already applied (disputed): ' + pid);
    }
    if (p.disputed === 1) fail('photo already disputed: ' + pid);
  }
}

console.log('mode:', DRY ? 'dry-run' : (ROLLBACK ? 'rollback' : 'apply'));
console.log('db:', DB_PATH);
console.log('checks: OK');
console.log('pairs verified:', PAIRS.length);
console.log('to hide:', HIDE.map(x => x[0]));
console.log('to dispute:', DISPUTE);

if (DRY) {
  console.log('DRY RUN: no changes made.');
  process.exit(0);
}

const backupDir = dirname(DB_PATH) + '/backups';
mkdirSync(backupDir, { recursive: true });

if (ROLLBACK) {
  const candidates = readdirSync(backupDir)
    .filter(name => name.startsWith('pair-recovery-') && name.endsWith('-originals.json'))
    .map(name => ({ name, path: join(backupDir, name) }))
    .map(item => {
      try { return { ...item, data: JSON.parse(readFileSync(item.path, 'utf8')) }; }
      catch { return null; }
    })
    .filter(item => item && item.data?.version === 1 &&
      item.data.batch === BATCH && item.data.dbPath === DB_PATH);

  if (candidates.length !== 1) {
    fail('rollback requires exactly one valid originals manifest for this DB and batch; found ' + candidates.length);
  }
  const manifest = candidates[0].data;
  const originals = manifest.originals;
  if (!Array.isArray(originals) || originals.length !== allChanged.length) {
    fail('invalid originals manifest: expected exactly ' + allChanged.length + ' rows');
  }
  if (typeof manifest.backupFile !== 'string' || !existsSync(manifest.backupFile)) {
    fail('backup file missing for manifest: ' + manifest.backupFile);
  }
  const ids = originals.map(o => o?.id).sort((a,b) => a-b);
  const expectedIds = [...allChanged].sort((a,b) => a-b);
  if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) fail('invalid originals manifest: target ID set mismatch');
  for (const o of originals) {
    if (!Number.isInteger(o.id) || ![0,1].includes(o.hidden) || ![0,1].includes(o.disputed) ||
        !(o.hidden_reason === null || typeof o.hidden_reason === 'string') ||
        !(o.disputed_reason === null || typeof o.disputed_reason === 'string') ||
        !(o.disputed_at === null || typeof o.disputed_at === 'string')) {
      fail('invalid originals manifest row for photo ' + o.id);
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const present = db.prepare(`SELECT id FROM photos WHERE id IN (${expectedIds.join(',')})`).all().map(r => r.id).sort((a,b) => a-b);
    if (JSON.stringify(present) !== JSON.stringify(expectedIds)) {
      throw new Error('rollback refused: one or more target photo rows are missing');
    }
    const stmt = db.prepare(`UPDATE photos SET hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ?, disputed_at = ? WHERE id = ?`);
    let restored = 0;
    for (const o of originals) {
      const res = stmt.run(o.hidden, o.hidden_reason, o.disputed, o.disputed_reason, o.disputed_at, o.id);
      if (res.changes !== 1) throw new Error('rollback expected 1 row for photo ' + o.id + ', got ' + res.changes);
      restored += res.changes;
    }
    if (restored !== expectedIds.length) throw new Error('rollback count mismatch');
    try { db.prepare("UPDATE changes SET reverted = 1 WHERE batch_id = ?").run(BATCH); } catch { /* optional audit table */ }
    db.exec('COMMIT');
    console.log('rollback done. restored:', restored, 'rows.');
    console.log('restored from:', candidates[0].path);
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('rollback failed:', e.message);
    process.exit(1);
  }
  process.exit(0);
}

// APPLY
// Save a unique, DB-bound manifest only after the SQLite backup succeeds.
const originals = allChanged.map(pid => {
  const p = photoById.get(pid);
  return {
    id: pid,
    hidden: p.hidden ?? 0,
    hidden_reason: p.hidden_reason ?? null,
    disputed: p.disputed ?? 0,
    disputed_reason: p.disputed_reason ?? null,
    disputed_at: p.disputed_at ?? null,
  };
});
const runId = new Date().toISOString().replace(/[-:.TZ]/g, '') + '-' + randomUUID();
const backup = join(backupDir, 'pair-recovery-' + runId + '.db');
const originalsFile = join(backupDir, 'pair-recovery-' + runId + '-originals.json');
if (existsSync(backup) || existsSync(originalsFile)) fail('backup run ID collision: ' + runId);
db.exec("VACUUM INTO '" + backup.replace(/'/g, "''") + "'");
if (!existsSync(backup)) fail('backup creation failed: ' + backup);
const manifest = {
  version: 1,
  batch: BATCH,
  runId,
  dbPath: DB_PATH,
  backupFile: backup,
  originals,
};
writeFileSync(originalsFile, JSON.stringify(manifest, null, 2), { flag: 'wx' });
console.log('originals saved:', originalsFile);
console.log('backup:', backup);

const ts = new Date().toISOString();
db.exec('BEGIN IMMEDIATE');
try {
  const hideStmt = db.prepare("UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = ?");
  const dispStmt = db.prepare("UPDATE photos SET disputed = 1, disputed_reason = ?, disputed_at = ? WHERE id = ?");
  const logStmt = db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                              VALUES (?,?,?,?,?,?,?,?,?)`);

  let hiddenChanged = 0;
  let disputedChanged = 0;

  for (const [pid, twin, carId, reg] of HIDE) {
    const orig = originals.find(o => o.id === pid);
    const reason = BATCH + ': pHash-дубликат, подтверждённый OCR, оставлен #' + twin;
    const res = hideStmt.run(reason, pid);
    if (res.changes !== 1) throw new Error('expected 1 changed row for hide ' + pid + ', got ' + res.changes);
    hiddenChanged += res.changes;
    logStmt.run(ts, carId, reg, 'update', 'photo.hidden', String(orig.hidden ?? 0), '1',
      'фото #' + pid + ' скрыто: pHash-дубликат #' + twin + ', OCR подтверждает карточку ' + reg, BATCH);
  }
  for (const pid of DISPUTE) {
    const orig = originals.find(o => o.id === pid);
    const carId = PHOTO_EXPECTED_CAR.get(pid);
    const reg = CAR_REG[carId];
    const reason = BATCH + ': pHash-дубликат, принадлежность не подтверждена OCR';
    const res = dispStmt.run(reason, ts, pid);
    if (res.changes !== 1) throw new Error('expected 1 changed row for dispute ' + pid + ', got ' + res.changes);
    disputedChanged += res.changes;
    logStmt.run(ts, carId, reg, 'update', 'photo.disputed', String(orig.disputed ?? 0), '1',
      'фото #' + pid + ' помечено спорным: pHash-дубликат, OCR не подтверждает принадлежность', BATCH);
  }

  if (hiddenChanged !== HIDE.length) throw new Error('hidden count mismatch: ' + hiddenChanged + ' != ' + HIDE.length);
  if (disputedChanged !== DISPUTE.length) throw new Error('disputed count mismatch: ' + disputedChanged + ' != ' + DISPUTE.length);

  db.exec('COMMIT');
  console.log('apply done.');
  console.log('hidden:', hiddenChanged);
  console.log('disputed:', disputedChanged);
} catch (e) {
  db.exec('ROLLBACK');
  console.error('apply failed:', e.message);
  process.exit(1);
}