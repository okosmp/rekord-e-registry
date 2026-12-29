#!/usr/bin/env node
// Безопасное исправление фотографий RE-1984-143 и RE-1984-323.
// По умолчанию dry-run. Применение только с --apply.
// Откат: --rollback
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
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

function hammingHex(a, b) {
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let n = 0;
  while (x > 0n) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }

// Проверки схемы
for (const col of ['hidden', 'hidden_reason', 'disputed', 'disputed_reason', 'disputed_at', 'phash']) {
  const cols = db.prepare('PRAGMA table_info(photos)').all().map(c => c.name);
  if (!cols.includes(col)) fail('missing column photos.' + col);
}
for (const col of ['id', 'registry_no']) {
  const cols = db.prepare('PRAGMA table_info(cars)').all().map(c => c.name);
  if (!cols.includes(col)) fail('missing column cars.' + col);
}

// Проверки существования карточек
for (const id of [RED, BLUE]) {
  const row = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(id);
  if (!row) fail('car not found: ' + id);
}

// Проверки фотографий и pHash
const photoById = new Map(db.prepare('SELECT * FROM photos').all().map(r => [r.id, r]));
for (const pid of [...HIDE.map(x => x[0]), ...DISPUTE]) {
  if (!photoById.has(pid)) fail('photo not found: ' + pid);
}
for (const [a, b] of PAIRS) {
  const pa = photoById.get(a);
  const pb = photoById.get(b);
  if (!pa || !pb) fail('pair photo missing: ' + a + ' / ' + b);
  if (!pa.phash || !pb.phash) fail('phash missing for ' + a + ' or ' + b);
  if (pa.phash !== pb.phash) fail('phash mismatch for pair ' + a + ' / ' + b);
  if (hammingHex(pa.phash, pb.phash) !== 0) fail('phash not exact for pair ' + a + ' / ' + b);
}

if (!ROLLBACK) {
  // Проверка, что операция ещё не применена
  for (const [pid] of HIDE) {
    const p = photoById.get(pid);
    if (p.hidden === 1 && String(p.hidden_reason || '').startsWith(BATCH)) {
      fail('already applied (hidden): ' + pid);
    }
  }
  for (const pid of DISPUTE) {
    const p = photoById.get(pid);
    if (p.disputed === 1 && String(p.disputed_reason || '').startsWith(BATCH)) {
      fail('already applied (disputed): ' + pid);
    }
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

if (ROLLBACK) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const updHidden = db.prepare("UPDATE photos SET hidden = 0, hidden_reason = NULL WHERE hidden_reason LIKE ? || ':%'");
    const updDisputed = db.prepare("UPDATE photos SET disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE disputed_reason LIKE ? || ':%'");
    const h = updHidden.run(BATCH);
    const d = updDisputed.run(BATCH);
    db.exec('COMMIT');
    console.log('rollback done. hidden restored:', h.changes, 'disputed restored:', d.changes);
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('rollback failed:', e.message);
    process.exit(1);
  }
  process.exit(0);
}

// APPLY
mkdirSync(dirname(DB_PATH) + '/backups', { recursive: true });
const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const backup = dirname(DB_PATH) + '/backups/pair-recovery-' + stamp + '.db';
db.exec("VACUUM INTO '" + backup.replace(/'/g, "''") + "'");
console.log('backup:', backup);

const ts = new Date().toISOString();
db.exec('BEGIN IMMEDIATE');
try {
  const hideStmt = db.prepare("UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = ?");
  const dispStmt = db.prepare("UPDATE photos SET disputed = 1, disputed_reason = ?, disputed_at = ? WHERE id = ?");
  const logStmt = db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                              VALUES (?,?,?,?,?,?,?,?,?)`);

  for (const [pid, twin, carId, reg] of HIDE) {
    hideStmt.run(BATCH + ': pHash-дубликат, подтверждённый OCR, оставлен #' + twin, pid);
    logStmt.run(ts, carId, reg, 'update', 'photo.hidden', '0', '1',
      'фото #' + pid + ' скрыто: pHash-дубликат #' + twin + ', OCR подтверждает карточку ' + reg, BATCH);
  }
  for (const pid of DISPUTE) {
    dispStmt.run(BATCH + ': pHash-дубликат, принадлежность не подтверждена OCR', ts, pid);
    const carId = pid < 41000 ? RED : BLUE;
    const reg = pid < 41000 ? 'RE-1984-143' : 'RE-1984-323';
    logStmt.run(ts, carId, reg, 'update', 'photo.disputed', '0', '1',
      'фото #' + pid + ' помечено спорным: pHash-дубликат, OCR не подтверждает принадлежность', BATCH);
  }

  db.exec('COMMIT');
  console.log('apply done.');
  console.log('hidden:', HIDE.length);
  console.log('disputed:', DISPUTE.length);
} catch (e) {
  db.exec('ROLLBACK');
  console.error('apply failed:', e.message);
  process.exit(1);
}
