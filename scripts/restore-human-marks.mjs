#!/usr/bin/env node
// Возвращает действие ручных меток пользователя после восстановления реестра фото.
//  1. Последняя метка photo_labels 'junk' (user) — фото скрывается (не удаляется).
//  2. Последняя метка 'keep' — фото возвращается в карточку метки, снимается спор/скрытие.
//  3. Ручные переносы из data/reassign-log.jsonl (method='manual-review') — car_id = to_car.
//  4. Фото с attr_source='human', скрытые восстановителем, снова показываются.
// Запуск: node scripts/restore-human-marks.mjs [--apply]
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = join(ROOT, 'data', 'rekord.db');
const APPLY = process.argv.includes('--apply');
const TS = new Date().toISOString();
const BATCH = 'manual-marks-restore-' + TS.replace(/[-:.TZ]/g, '').slice(0, 14);

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA busy_timeout = 30000;');
const all = (sql, a = []) => db.prepare(sql).all(...a);
const one = (sql, a = []) => db.prepare(sql).get(...a);
const run = (sql, a = []) => db.prepare(sql).run(...a);

const report = { startedAt: TS, batch: BATCH, apply: APPLY, junkHidden: 0, keepRestored: 0, keepMoved: 0, manualMoved: 0, humanUnhidden: 0, skipped: [], oldCardEmpty: [] };
const jsonl = (o) => appendFileSync(join(ROOT, 'data', 'manual-marks-restore-log.jsonl'), JSON.stringify({ ts: TS, ...o }) + '\n');
const log = (carId, reg, field, oldValue, newValue, note) => {
  if (!APPLY) return;
  run(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
       VALUES (?,?,?,?,?,?,?,?,?)`, [TS, carId, reg, 'update', field,
    oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue), note, BATCH]);
};

if (APPLY) {
  mkdirSync(join(ROOT, 'data', 'backups'), { recursive: true });
  const bak = join(ROOT, 'data', 'backups', `manual-marks-restore-${TS.replace(/[-:.TZ]/g, '').slice(0, 14)}.db`);
  if (existsSync(bak)) throw new Error('backup exists: ' + bak);
  db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  console.log('backup:', bak);
}

const carById = new Map(all('SELECT id, registry_no FROM cars').map(r => [r.id, r]));
const photoById = new Map(all('SELECT id, car_id, hidden, disputed, attr_source, url FROM photos').map(r => [r.id, r]));

// --- 1–2. Метки photo_labels ---
// Берём только ручные метки пользователя; автоматические (recheck-disputed) не перекрывают их.
const labels = all("SELECT id, photo_id, car_id, registry_no, url, label, source, created_at, reason FROM photo_labels WHERE source IN ('user','user_sheet') ORDER BY id");
const latestByPid = new Map();
const latestByUrl = new Map();
for (const l of labels) {
  latestByPid.set(l.photo_id, l);
  latestByUrl.set(l.url, l);
}
const decisions = new Map(); // photo_id -> { label, carId, registryNo, from }
for (const [pid, l] of latestByPid) decisions.set(pid, { label: l.label, carId: l.car_id, registryNo: l.registry_no, from: 'photo_id', labelId: l.id });
for (const ph of photoById.values()) {
  if (!decisions.has(ph.id) && latestByUrl.has(ph.url)) {
    const l = latestByUrl.get(ph.url);
    decisions.set(ph.id, { label: l.label, carId: l.car_id, registryNo: l.registry_no, from: 'url', labelId: l.id });
  }
}
// Отдельной транзакцией, чтобы не смешивать с остальными правками
if (APPLY) db.exec('BEGIN');
try {
  for (const [pid, d] of decisions) {
    const ph = photoById.get(pid);
    if (!ph) continue;
    if (d.label === 'junk') {
      if (ph.hidden === 1) continue;
      const reason = 'ручная метка пользователя: мусор (photo_labels #' + d.labelId + ')';
      if (APPLY) run('UPDATE photos SET hidden=1, hidden_reason=? WHERE id=?', [reason, pid]);
      log(ph.car_id, carById.get(ph.car_id)?.registry_no, 'photo.hidden', '0', '1',
        `фото #${pid} скрыто по ручной метке пользователя «мусор»`);
      jsonl({ action: 'hide_junk_label', photo_id: pid, label_id: d.labelId, car: ph.car_id });
      report.junkHidden++;
      ph.hidden = 1;
      continue;
    }
    if (d.label === 'keep') {
      const targetCar = carById.has(d.carId) ? d.carId : null;
      const needUnhide = ph.hidden === 1;
      const needUndispute = ph.disputed === 1;
      const needMove = !!(targetCar && ph.car_id !== targetCar);
      if (!needUnhide && !needUndispute && !needMove) continue;
      if (needMove) {
        const otherVis = one('SELECT COUNT(*) c FROM photos WHERE car_id=? AND COALESCE(hidden,0)=0 AND id!=?', [ph.car_id, pid]).c;
        if (!otherVis) report.oldCardEmpty.push({ photo_id: pid, from: ph.car_id, to: targetCar });
      }
      if (APPLY) run('UPDATE photos SET hidden=0, hidden_reason=NULL, disputed=0, disputed_reason=NULL, disputed_at=NULL, car_id=? WHERE id=?',
        [needMove && targetCar ? targetCar : ph.car_id, pid]);
      if (needMove && targetCar) {
        log(targetCar, carById.get(targetCar)?.registry_no, 'photo.car_id', ph.car_id, targetCar,
          `фото #${pid} возвращено в карточку по ручной метке пользователя «нужное фото»`);
        jsonl({ action: 'move_keep_label', photo_id: pid, from: ph.car_id, to: targetCar, label_id: d.labelId });
        report.keepMoved++;
        ph.car_id = targetCar;
      }
      if (needUnhide || needUndispute) {
        log(ph.car_id, carById.get(ph.car_id)?.registry_no, 'photo.restore', 1, 0,
          `фото #${pid} возвращено в реестр по ручной метке пользователя «нужное фото»`);
        jsonl({ action: 'restore_keep_label', photo_id: pid, unhidden: needUnhide, undisputed: needUndispute, label_id: d.labelId });
        report.keepRestored++;
        ph.hidden = 0;
        ph.disputed = 0;
      }
    }
  }

  // --- 3. Ручные переносы (manual-review) ---
  const logPath = join(ROOT, 'data', 'reassign-log.jsonl');
  const latestManual = new Map();
  if (existsSync(logPath)) {
    for (const line of readFileSync(logPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let x; try { x = JSON.parse(line); } catch { continue; }
      if (x.method !== 'manual-review' || !x.photo_id || !x.to_car) continue;
      if (x.ts && x.ts < '2026-12-24T16:43:00') continue;
      latestManual.set(x.photo_id, x);
    }
  }
  for (const [pid, x] of latestManual) {
    const ph = photoById.get(pid);
    if (!ph || !carById.has(x.to_car) || ph.car_id === x.to_car) continue;
    const dec = decisions.get(pid);
    if (dec && dec.label === 'junk') continue;
    if (dec && dec.label === 'keep' && dec.carId !== x.to_car) {
      report.skipped.push({ photo_id: pid, reason: 'конфликт: метка keep и ручной перенос указывают разные карточки', keep: dec.carId, move: x.to_car });
      continue;
    }
    const otherVis = one('SELECT COUNT(*) c FROM photos WHERE car_id=? AND COALESCE(hidden,0)=0 AND id!=?', [ph.car_id, pid]).c;
    if (!otherVis) report.oldCardEmpty.push({ photo_id: pid, from: ph.car_id, to: x.to_car });
    if (APPLY) run('UPDATE photos SET car_id=? WHERE id=?', [x.to_car, pid]);
    log(x.to_car, carById.get(x.to_car)?.registry_no, 'photo.car_id', ph.car_id, x.to_car,
      `фото #${pid} перенесено обратно по ручной проверке (${x.ts})`);
    jsonl({ action: 'restore_manual_review_move', photo_id: pid, from: ph.car_id, to: x.to_car, ts: x.ts });
    report.manualMoved++;
    ph.car_id = x.to_car;
  }

  // --- 4. Фото с ручной атрибуцией (attr_source='human'), скрытые восстановителем ---
  const hiddenByRepair = all(`SELECT id, car_id, attr_source, hidden_reason FROM photos
      WHERE COALESCE(hidden,0)=1 AND attr_source='human' AND hidden_reason LIKE 'похожий кадр%'`);
  for (const ph of hiddenByRepair) {
    const touchedByRepair = one(`SELECT 1 x FROM changes WHERE batch_id LIKE 'photo-registry-repair-%'
        AND field='photo.hidden' AND new_value='1' AND note LIKE ?`, [`%#${ph.id} %`]);
    if (!touchedByRepair) continue;
    if (APPLY) run('UPDATE photos SET hidden=0, hidden_reason=NULL WHERE id=?', [ph.id]);
    log(ph.car_id, carById.get(ph.car_id)?.registry_no, 'photo.hidden', '1', '0',
      `фото #${ph.id} снова показано: ручная метка атрибуции (attr_source=human) не скрывается автоматически`);
    jsonl({ action: 'unhide_human_attr', photo_id: ph.id, car: ph.car_id, reason: ph.hidden_reason });
    report.humanUnhidden++;
  }

  if (APPLY) db.exec('COMMIT');
} catch (e) {
  if (APPLY) { try { db.exec('ROLLBACK'); } catch {} }
  throw e;
}

report.finishedAt = new Date().toISOString();
report.stats = one(`SELECT
  (SELECT COUNT(*) FROM cars) cars,
  (SELECT COUNT(*) FROM photos) photos,
  (SELECT COUNT(*) FROM photos WHERE COALESCE(hidden,0)=0) visible,
  (SELECT COUNT(*) FROM photos WHERE disputed=1) disputed,
  (SELECT COUNT(*) FROM cars WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.car_id=cars.id AND COALESCE(p.hidden,0)=0)) cars_no_photo`);
if (APPLY) writeFileSync(join(ROOT, 'data', 'manual-marks-restore.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
db.close();
