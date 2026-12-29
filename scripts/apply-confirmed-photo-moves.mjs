#!/usr/bin/env node
// Безопасное применение подтверждённых переносов фотографий (car_id).
// Источник: data/photo-correction-plan.json (только confirmed_wrong с известным целевым car_id).
// По умолчанию dry-run. Применение только с --apply. Откат: --rollback <manifest>.
//
// Гарантии:
//  - не меняет спорные/неподтверждённые фотографии;
//  - не удаляет фотографии и не объединяет карточки;
//  - перед применением создаёт резервную копию БД (VACUUM INTO);
//  - сохраняет originals-manifest для безопасного отката;
//  - проверяет соответствие plan и текущей БД перед применением;
//  - каждая операция имеет журнал (JSONL) и запись в changes.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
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
const ROLLBACK_MANIFEST = getArg('--rollback');
const DRY = !APPLY && !ROLLBACK;
const DB_PATH = resolve(getArg('--db') || join(ROOT, 'data', 'rekord.db'));
const PLAN_PATH = resolve(getArg('--plan') || join(ROOT, 'data', 'photo-correction-plan.json'));
const BATCH_PREFIX = 'confirmed-photo-move';

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }

if (!existsSync(PLAN_PATH)) fail('plan not found: ' + PLAN_PATH);
const plan = JSON.parse(readFileSync(PLAN_PATH, 'utf8'));
const rawMoves = Array.isArray(plan.moves) ? plan.moves : [];
const moves = rawMoves.filter(m => m.old_car_id && m.new_car_id && m.old_car_id !== m.new_car_id && !m.duplicate_in_target);
if (moves.length === 0) fail('no applicable moves in plan');

const db = DRY ? new DatabaseSync(DB_PATH, { readOnly: true }) : new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');

for (const col of ['id', 'car_id', 'url', 'phash', 'hidden', 'hidden_reason', 'disputed', 'disputed_reason', 'disputed_at']) {
  const cols = db.prepare('PRAGMA table_info(photos)').all().map(c => c.name);
  if (!cols.includes(col)) fail('missing column photos.' + col);
}
for (const col of ['id', 'registry_no']) {
  const cols = db.prepare('PRAGMA table_info(cars)').all().map(c => c.name);
  if (!cols.includes(col)) fail('missing column cars.' + col);
}

const carById = new Map(db.prepare('SELECT id, registry_no FROM cars').all().map(r => [r.id, r]));
for (const m of moves) {
  if (!carById.has(m.old_car_id)) fail('old car not found: ' + m.old_car_id);
  if (!carById.has(m.new_car_id)) fail('new car not found: ' + m.new_car_id);
}

if (!ROLLBACK) {
  const photoById = new Map(db.prepare('SELECT * FROM photos').all().map(r => [r.id, r]));
  for (const m of moves) {
    const p = photoById.get(m.photo_id);
    if (!p) fail('photo not found: ' + m.photo_id);
    if (p.car_id !== m.old_car_id) fail('plan mismatch: photo ' + m.photo_id + ' is in ' + p.car_id + ', plan expects ' + m.old_car_id);
    if (p.hidden === 1 || p.disputed === 1) fail('photo ' + m.photo_id + ' is already hidden or disputed; refusing to move');
    const dup = db.prepare('SELECT id FROM photos WHERE car_id = ? AND url = ?').get(m.new_car_id, p.url);
    if (dup) fail('duplicate URL in target car for photo ' + m.photo_id + ': existing photo ' + dup.id);
  }
}
const photoById = new Map(db.prepare('SELECT * FROM photos').all().map(r => [r.id, r]));

console.log('mode:', DRY ? 'dry-run' : (ROLLBACK ? 'rollback' : 'apply'));
console.log('db:', DB_PATH);
console.log('plan:', PLAN_PATH);
console.log('checks: OK');
console.log('moves:', moves.length);
for (const m of moves) {
  console.log('  photo', m.photo_id, (m.old_car_key || m.old_car_id), '->', (m.new_car_key || m.new_car_id));
}

// Rollback path
if (ROLLBACK) {
  if (!ROLLBACK_MANIFEST || !existsSync(ROLLBACK_MANIFEST)) fail('manifest not found: ' + ROLLBACK_MANIFEST);
  const manifest = JSON.parse(readFileSync(ROLLBACK_MANIFEST, 'utf8'));
  if (manifest.version !== 1) fail('invalid manifest version');
  if (manifest.dbPath !== DB_PATH) fail('manifest dbPath mismatch');
  const originals = manifest.originals;
  if (!Array.isArray(originals) || originals.length !== moves.length) fail('invalid manifest: expected ' + moves.length + ' originals, got ' + (originals?.length));
  const expectedIds = moves.map(m => m.photo_id).sort((a,b) => a-b);
  const ids = originals.map(o => o.id).sort((a,b) => a-b);
  if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) fail('manifest ID set mismatch');
  for (const o of originals) {
    if (!Number.isInteger(o.id) || ![0,1].includes(o.hidden) || ![0,1].includes(o.disputed) ||
        !(o.hidden_reason === null || typeof o.hidden_reason === 'string') ||
        !(o.disputed_reason === null || typeof o.disputed_reason === 'string') ||
        !(o.disputed_at === null || typeof o.disputed_at === 'string') ||
        typeof o.old_car_id !== 'string') {
      fail('invalid manifest row for photo ' + o.id);
    }
  }
  if (typeof manifest.backupFile !== 'string' || !existsSync(manifest.backupFile)) fail('backup file missing: ' + manifest.backupFile);

  db.exec('BEGIN IMMEDIATE');
  try {
    const present = db.prepare(`SELECT id FROM photos WHERE id IN (${expectedIds.join(',')})`).all().map(r => r.id).sort((a,b) => a-b);
    if (JSON.stringify(present) !== JSON.stringify(expectedIds)) throw new Error('target photo rows missing');
    const stmt = db.prepare('UPDATE photos SET car_id = ?, hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ?, disputed_at = ? WHERE id = ?');
    let restored = 0;
    for (const o of originals) {
      const res = stmt.run(o.old_car_id, o.hidden, o.hidden_reason, o.disputed, o.disputed_reason, o.disputed_at, o.id);
      if (res.changes !== 1) throw new Error('expected 1 row for photo ' + o.id + ', got ' + res.changes);
      restored += res.changes;
    }
    if (restored !== expectedIds.length) throw new Error('rollback count mismatch');
    db.exec('COMMIT');
    console.log('rollback done. restored:', restored, 'rows.');
    console.log('from manifest:', ROLLBACK_MANIFEST);
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('rollback failed:', e.message);
    process.exit(1);
  }
  process.exit(0);
}

if (DRY) {
  console.log('DRY RUN: no changes made.');
  process.exit(0);
}

// APPLY
const backupDir = dirname(DB_PATH) + '/backups';
mkdirSync(backupDir, { recursive: true });
const runId = new Date().toISOString().replace(/[-:.TZ]/g, '') + '-' + randomUUID();
const backup = join(backupDir, BATCH_PREFIX + '-' + runId + '.db');
const manifestFile = join(backupDir, BATCH_PREFIX + '-' + runId + '-originals.json');
if (existsSync(backup) || existsSync(manifestFile)) fail('run ID collision: ' + runId);

db.exec("VACUUM INTO '" + backup.replace(/'/g, "''") + "'");
if (!existsSync(backup)) fail('backup creation failed: ' + backup);

const originals = moves.map(m => {
  const p = photoById.get(m.photo_id);
  return {
    id: m.photo_id,
    old_car_id: p.car_id,
    hidden: p.hidden ?? 0,
    hidden_reason: p.hidden_reason ?? null,
    disputed: p.disputed ?? 0,
    disputed_reason: p.disputed_reason ?? null,
    disputed_at: p.disputed_at ?? null,
  };
});
const manifest = {
  version: 1,
  batch: BATCH_PREFIX,
  runId,
  dbPath: DB_PATH,
  planPath: PLAN_PATH,
  backupFile: backup,
  originals,
};
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), { flag: 'wx' });
console.log('backup:', backup);
console.log('manifest:', manifestFile);

const ts = new Date().toISOString();
db.exec('BEGIN IMMEDIATE');
try {
  const moveStmt = db.prepare('UPDATE photos SET car_id = ?, hidden = 0, hidden_reason = NULL, disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE id = ?');
  const logStmt = db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                              VALUES (?,?,?,?,?,?,?,?,?)`);

  let moved = 0;
  for (const m of moves) {
    const res = moveStmt.run(m.new_car_id, m.photo_id);
    if (res.changes !== 1) throw new Error('expected 1 changed row for move ' + m.photo_id + ', got ' + res.changes);
    moved += res.changes;
    const oldReg = carById.get(m.old_car_id)?.registry_no || m.old_car_id;
    const newReg = carById.get(m.new_car_id)?.registry_no || m.new_car_id;
    const reason = m.evidence || 'confirmed wrong assignment';
    logStmt.run(ts, m.old_car_id, oldReg, 'update', 'photo.car_id', m.old_car_id, m.new_car_id,
      'confirmed move: photo #' + m.photo_id + ' from ' + oldReg + ' to ' + newReg + ': ' + reason, BATCH_PREFIX + '-' + runId);
    appendFileSync(join(dirname(DB_PATH), 'confirmed-photo-move-log.jsonl'),
      JSON.stringify({ ts, batch: BATCH_PREFIX + '-' + runId, action: 'move_confirmed',
        photo_id: m.photo_id, from_car_id: m.old_car_id, from_car_key: m.old_car_key || oldReg,
        to_car_id: m.new_car_id, to_car_key: m.new_car_key || newReg,
        evidence: reason, evidence_urls: m.evidence_urls || [] }) + '\n');
  }
  if (moved !== moves.length) throw new Error('move count mismatch: ' + moved + ' != ' + moves.length);
  db.exec('COMMIT');
  console.log('apply done. moved:', moved);
} catch (e) {
  db.exec('ROLLBACK');
  console.error('apply failed:', e.message);
  process.exit(1);
}
