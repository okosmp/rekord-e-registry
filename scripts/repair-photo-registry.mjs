#!/usr/bin/env node
// Восстановление реестра фото на состояние 24.12 (снимок rekord-current.zip)
// с сохранением проверенных исправлений и безопасной чисткой дублей.
//
// Что делает:
//  1. Делает резервную копию базы (VACUUM INTO).
//  2. Возвращает фото из снимка 24.12: удалённые строки (если файл на диске)
//     и привязку car_id. Исключение — переносы после 24.12, которые
//     подтверждены точным OCR номера новой карточки.
//  3. Удалённые (объединённые) карточки заменяет на карточку-получатель.
//  4. Лишние фото, добавленные 27–28.12, скрывает (не удаляет).
//  5. Точные OCR-несовпадения переносит в единственную подходящую карточку,
//     близкие — помечает спорными и скрывает, если у карточки есть другие фото.
//  6. Скрывает дубликаты внутри карточки (MD5 / pHash), не удаляя строки и
//     не оставляя карточку без видимых фото. Межкарточные дубли — только спорные.
//
// Запуск: node scripts/repair-photo-registry.mjs [--dry-run]
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = join(ROOT, 'data', 'rekord.db');
const SNAP_DB = join(ROOT, 'tmp', 'zipdb', 'rekord.db');
const ZIP_PATH = join(ROOT, 'rekord-current.zip');
const DRY = process.argv.includes('--dry-run');
const TS = new Date().toISOString();
const BATCH = 'photo-registry-repair-' + TS.replace(/[-:.TZ]/g, '').slice(0, 14);

function ensureSnapshot() {
  if (existsSync(SNAP_DB)) return;
  if (DRY) throw new Error('snapshot missing in dry-run: ' + SNAP_DB);
  mkdirSync(dirname(SNAP_DB), { recursive: true });
  execFileSync('unzip', ['-o', '-j', ZIP_PATH, 'data/rekord.db', '-d', dirname(SNAP_DB)]);
}

const CYR = {
  A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', N: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х', I: 'І',
  D: 'Д', F: 'Ф', G: 'Г', J: 'Л', L: 'Л', Q: 'О', S: 'С', U: 'Ц', V: 'В', W: 'Ш', Z: 'З', R: 'Р',
};
const ALPHA = new Set([...'0123456789АВЕКМНОРСТУХІЇЄҐ']);
export function canonPlate(s) {
  return [...String(s || '').toUpperCase()].map(ch => CYR[ch] || ch).join('').replace(/[^0-9А-ЯЁІЇЄҐ]/g, '');
}
function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
function edits1(w) {
  const out = new Set();
  for (let i = 0; i < w.length; i++) {
    out.add(w.slice(0, i) + w.slice(i + 1));
    for (const c of ALPHA) if (c !== w[i]) out.add(w.slice(0, i) + c + w.slice(i + 1));
  }
  for (let i = 0; i <= w.length; i++) for (const c of ALPHA) out.add(w.slice(0, i) + c + w.slice(i));
  return out;
}

function resolveLocalUrl(id, oldUrl, oldUrlToCurrent) {
  const exts = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
  if (oldUrl && oldUrl.startsWith('/images/')) {
    if (existsSync(join(ROOT, 'public', oldUrl))) return oldUrl;
    const m = oldUrl.match(/^(.*)\.([a-z0-9]+)$/i);
    if (m) for (const e of exts) { const p = `${m[1]}.${e}`; if (existsSync(join(ROOT, 'public', p))) return p; }
  }
  for (const d of ['remote', 'disputed', 'forum', 'drive2', 'platesmania', 'autoria', 'avby', 'drom', 'kufar', 'avito', 'oldcarfoto', 'commons']) {
    for (const e of exts) {
      const p = `/images/${d}/${id}.${e}`;
      if (existsSync(join(ROOT, 'public', p))) return p;
    }
  }
  if (oldUrl && oldUrlToCurrent.has(oldUrl)) return oldUrlToCurrent.get(oldUrl);
  return null;
}

function main() {
  ensureSnapshot();
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 30000;');
  const snap = new DatabaseSync(SNAP_DB, { readOnly: true });

  // --- бэкап ---
  mkdirSync(join(ROOT, 'data', 'backups'), { recursive: true });
  const bak = join(ROOT, 'data', 'backups', `auto-photo-restore-${TS.replace(/[-:.TZ]/g, '').slice(0, 14)}.db`);
  if (!DRY) {
    if (existsSync(bak)) throw new Error('backup exists: ' + bak);
    db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
    console.log('backup:', bak);
  }

  const ocrRaw = JSON.parse(readFileSync(join(ROOT, 'tmp', 'ocr-map.json'), 'utf8'));
  const ocrMap = ocrRaw.ocr || ocrRaw;
  // Дополнительные кандидаты номеров из отчётов OCR (полные тексты/варианты)
  const candMap = new Map();
  for (const f of ['pm-all-local-report.jsonl', 'scan-a.jsonl', 'scan-b.jsonl', 'scan-c.jsonl', 'scan-d.jsonl']) {
    const p = join(ROOT, 'data', f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (d.photo_id == null) continue;
      const set = candMap.get(d.photo_id) || new Set();
      for (const k of ['ocr_plate_canon', 'ocr_plate']) if (d[k]) set.add(d[k]);
      for (const c of d.ocr_candidates || []) set.add(c);
      candMap.set(d.photo_id, set);
    }
  }
  const PLATE_FORMS = [
    /^[АВЕКМНОРСТУХ]\d{3}[АВЕКМНОРСТУХ]{2}\d{2,3}$/,
    /^[АВЕКМНОРСТУХ]\d{4}\d{2,3}$/,
    /^[АВЕКМНОРСТУХ]\d{4}[АВЕКМНОРСТУХ]{2}$/,
    /^\d{4}[АВЕКМНОРСТУХ]{2}\d{1,2}$/,
    /^\d{4}[АВЕКМНОРСТУХ]{2}$/,
    /^\d{3}[АВЕКМНОРСТУХ]{3}\d{2}$/,
    /^\d{5}[АВЕКМНОРСТУХ]{2}$/,
    /^\d{4}[АВЕКМНОРСТУХ]{2}\d{2,3}$/,
  ];
  const isValidPlate = (c) => c && c.length >= 6 && PLATE_FORMS.some(re => re.test(c));
  const isPlausibleOcr = (c) => c && c.length >= 6 && c.length <= 10 && /(?=.*\d{2,})(?=.*[А-ЯЁІЇЄҐ]{2,})/.test(c);
  const candidatesOf = (photoId) => {
    const out = new Set();
    const add = (s) => { const c = canonPlate(s); if (isPlausibleOcr(c)) out.add(c); };
    add(ocrMap[String(photoId)] || '');
    for (const c of candMap.get(photoId) || []) add(c);
    return [...out];
  };
  // Перенос после 24.12 остаётся, только если OCR ясно поддерживает новую карточку
  const moveEvidence = (photoId, newPlate, oldPlate) => {
    if (!isValidPlate(newPlate)) return false;
    const primary = canonPlate(ocrMap[String(photoId)] || '');
    const cands = candidatesOf(photoId);
    const supports = (plate, usePrimaryNear) => {
      if (!plate) return false;
      if (cands.includes(plate)) return true;
      return usePrimaryNear && primary.length >= 6 && lev(primary, plate) <= 1;
    };
    return supports(newPlate, true) && !supports(oldPlate, true);
  };
  const log = (action, field, carId, reg, oldValue, newValue, note) => {
    if (DRY) return;
    db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                VALUES (?,?,?,?,?,?,?,?,?)`).run(TS, carId, reg, action, field,
      oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue), note, BATCH);
  };
  const jsonl = (obj) => { if (DRY) return; appendFileSync(join(ROOT, 'data', 'photo-registry-repair-log.jsonl'), JSON.stringify({ ts: TS, ...obj }) + '\n'); };

  const curCars = new Map(db.prepare('SELECT id, registry_no, plate FROM cars').all().map(r => [r.id, r]));
  const curByReg = new Map([...curCars.values()].map(r => [r.registry_no, r.id]));
  const snapCars = new Map(snap.prepare('SELECT id, registry_no, plate FROM cars').all().map(r => [r.id, r]));
  const snapByReg = new Map([...snapCars.values()].map(r => [r.registry_no, r.id]));

  // Удалённые карточки (объединения) → карточка-получатель
  const mergeTarget = new Map();
  for (const r of db.prepare("SELECT registry_no, note FROM changes WHERE action='delete' AND note LIKE 'Объединена с %' ORDER BY ts").all()) {
    const from = snapByReg.get(r.registry_no) || curByReg.get(r.registry_no);
    const m = String(r.note || '').match(/RE-\d{4}-\d+/);
    const to = m ? curByReg.get(m[0]) : null;
    if (from && to) mergeTarget.set(from, to);
  }
  // Для старых id удалённых карточек
  for (const [sid, sc] of snapCars) {
    if (curCars.has(sid)) continue;
    const curId = curByReg.get(sc.registry_no);
    if (curId) mergeTarget.set(sid, curId);
  }

  const curPhotos = new Map(db.prepare('SELECT * FROM photos').all().map(r => [r.id, r]));
  const snapPhotos = snap.prepare('SELECT * FROM photos').all();
  const snapPhotoIds = new Set(snapPhotos.map(r => r.id));

  const oldUrlToCurrent = new Map();
  for (const sp of snapPhotos) {
    const cp = curPhotos.get(sp.id);
    if (cp && cp.url !== sp.url) oldUrlToCurrent.set(sp.url, cp.url);
  }

  const report = {
    startedAt: TS, batch: BATCH, restoredRows: 0, restoredRowsSkippedNoFile: [],
    revertedCarId: 0, keptVerifiedMove: 0, hiddenNewDuringIncident: 0, keptNewPhotos: 0,
    exactOcrMoved: 0, nearOcrDisputed: 0, crossCardDuplicates: [], withinCardHidden: 0,
    hiddenBroken: 0, skippedNoFile: [],
  };

  const mappedCarOfOldPhoto = (sp) => {
    if (curCars.has(sp.car_id)) return sp.car_id;
    return mergeTarget.get(sp.car_id) || null;
  };

  // baseline photos per car (для решения по новым фото)
  const baselineByCar = new Map();
  for (const sp of snapPhotos) {
    const car = mappedCarOfOldPhoto(sp);
    if (car) baselineByCar.set(car, (baselineByCar.get(car) || 0) + 1);
  }

  if (!DRY) db.exec('BEGIN');
  try {
    // --- 1. Восстановление снимка 24.12 ---
    const insCols = ['id', 'car_id', 'url', 'year', 'caption', 'kind', 'position', 'created_at',
      'phash', 'dhash', 'color_hash', 'orb_count', 'disputed', 'disputed_reason', 'disputed_at',
      'angle', 'angle_conf', 'photo_type', 'photo_type_conf', 'attr_source', 'hidden', 'hidden_reason'];
    const ins = DRY ? null : db.prepare(`INSERT INTO photos (${insCols.join(',')}) VALUES (${insCols.map(() => '?').join(',')})`);
    const updCar = DRY ? null : db.prepare('UPDATE photos SET car_id=?, hidden=0, hidden_reason=NULL, disputed=?, disputed_reason=?, disputed_at=? WHERE id=?');
    const hideNew = DRY ? null : db.prepare('UPDATE photos SET hidden=1, hidden_reason=? WHERE id=?');

    for (const sp of snapPhotos) {
      const targetCar = mappedCarOfOldPhoto(sp);
      if (!targetCar) { report.restoredRowsSkippedNoFile.push({ id: sp.id, reason: 'no car' }); continue; }
      const cp = curPhotos.get(sp.id);
      if (cp) {
        const oldCar = targetCar;
        const curCar = cp.car_id;
        let finalCar = oldCar;
        if (curCar !== oldCar) {
          const ocr = canonPlate(ocrMap[String(sp.id)] || '');
          const pCur = canonPlate(curCars.get(curCar)?.plate);
          const pOld = canonPlate(curCars.get(oldCar)?.plate);
          const dCur = pCur ? lev(ocr, pCur) : 99;
          const dOld = pOld ? lev(ocr, pOld) : 99;
          // Перенос после 24.12 оставляем только при ясном OCR-совпадении с новой карточкой
          const ocrNewPlate = canonPlate(curCars.get(curCar)?.plate);
          const ocrOldPlate = canonPlate(curCars.get(oldCar)?.plate);
          if (moveEvidence(sp.id, ocrNewPlate, ocrOldPlate) || (ocr.length >= 5 && dCur <= 1 && dCur < dOld && isValidPlate(ocrNewPlate))) {
            finalCar = curCar;
            report.keptVerifiedMove++;
            jsonl({ action: 'keep_verified_move', photo_id: sp.id, from: oldCar, to: curCar, ocr, card_plate: curCars.get(curCar)?.plate });
          } else {
            report.revertedCarId++;
            log('update', 'photo.car_id', oldCar, curCars.get(oldCar)?.registry_no, curCar, oldCar,
              `реестр фото восстановлен на 24.12 (OCR «${ocr || '—'}» не подтверждает перенос)`);
            jsonl({ action: 'revert_car_id', photo_id: sp.id, from: curCar, to: oldCar, ocr });
          }
        }
        const localUrl = cp.url || resolveLocalUrl(sp.id, sp.url, oldUrlToCurrent) || sp.url;
        if (!localUrl.startsWith('/images/') || !existsSync(join(ROOT, 'public', localUrl))) {
          report.skippedNoFile.push({ id: sp.id, car: curCars.get(finalCar)?.registry_no, url: localUrl, reason: 'baseline photo file missing' });
        }
        // URL оставляем текущий локальный; скрытие/споры возвращаем к снимку
        if (!DRY) {
          updCar.run(finalCar, sp.disputed ?? 0, sp.disputed_reason ?? null, sp.disputed_at ?? null, sp.id);
          if (localUrl !== cp.url) db.prepare('UPDATE photos SET url=? WHERE id=?').run(localUrl, sp.id);
        }
      } else {
        const localUrl = resolveLocalUrl(sp.id, sp.url, oldUrlToCurrent);
        if (!localUrl) {
          report.restoredRowsSkippedNoFile.push({ id: sp.id, car: curCars.get(targetCar)?.registry_no, url: sp.url, reason: 'file not found' });
          continue;
        }
        if (!DRY) {
          ins.run(sp.id, targetCar, localUrl, sp.year ?? null, sp.caption ?? null, sp.kind ?? 'listing', sp.position ?? 0, sp.created_at,
            sp.phash ?? null, sp.dhash ?? null, sp.color_hash ?? null, sp.orb_count ?? null,
            sp.disputed ?? 0, sp.disputed_reason ?? null, sp.disputed_at ?? null,
            sp.angle ?? null, sp.angle_conf ?? null, sp.photo_type ?? null, sp.photo_type_conf ?? null,
            sp.attr_source ?? null, 0, null);
          log('create', 'photo', targetCar, curCars.get(targetCar)?.registry_no, null, localUrl,
            `фото #${sp.id} возвращено из снимка 24.12`);
          jsonl({ action: 'restore_row', photo_id: sp.id, car: targetCar, url: localUrl });
        }
        report.restoredRows++;
      }
    }

    // --- 2. Новые фото, добавленные 27–28.12 ---
    for (const cp of curPhotos.values()) {
      if (snapPhotoIds.has(cp.id)) continue;
      const carHasBaseline = (baselineByCar.get(cp.car_id) || 0) > 0;
      if (carHasBaseline) {
        if (!DRY) hideNew.run('добавлено 27–28.12 во время сбоя; реестр восстановлен на 24.12', cp.id);
        log('update', 'photo.hidden', cp.car_id, curCars.get(cp.car_id)?.registry_no, '0', '1',
          `фото #${cp.id} скрыто: добавлено во время сбоя, у карточки есть фото из снимка 24.12`);
        jsonl({ action: 'hide_new_photo', photo_id: cp.id, car: cp.car_id });
        report.hiddenNewDuringIncident++;
      } else {
        report.keptNewPhotos++;
      }
    }

    // --- 2b. Визуально подтверждённые чужие фото (photo-audit.json) ---
    const visibleByCar = new Map();
    for (const r of db.prepare('SELECT id, car_id FROM photos WHERE COALESCE(hidden,0)=0').all()) {
      if (!visibleByCar.has(r.car_id)) visibleByCar.set(r.car_id, []);
      visibleByCar.get(r.car_id).push(r.id);
    }
    const movePhoto = (phId, fromCar, targetId, note) => {
      if (!DRY) db.prepare('UPDATE photos SET car_id=?, hidden=0, hidden_reason=NULL, disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?').run(targetId, phId);
      log('update', 'photo.car_id', fromCar, curCars.get(fromCar)?.registry_no, fromCar, targetId, note);
      jsonl({ action: 'move_verified', photo_id: phId, from: fromCar, to: targetId, note });
      const a = visibleByCar.get(fromCar) || []; visibleByCar.set(fromCar, a.filter(x => x !== phId));
      const b = visibleByCar.get(targetId) || []; b.push(phId); visibleByCar.set(targetId, b);
    };
    const hideIfPossible = (phId, carId, reason) => {
      const vis = visibleByCar.get(carId) || [];
      const canHide = vis.length > 1;
      if (!DRY) db.prepare('UPDATE photos SET disputed=1, disputed_reason=?, disputed_at=?, hidden=?, hidden_reason=? WHERE id=?')
        .run(reason, TS, canHide ? 1 : 0, canHide ? reason : null, phId);
      log('update', 'photo.disputed', carId, curCars.get(carId)?.registry_no, null, reason,
        `фото #${phId}: ${reason}${canHide ? '; скрыто до проверки' : '; оставлено, это единственное фото'}`);
      if (canHide) visibleByCar.set(carId, vis.filter(x => x !== phId));
      return canHide;
    };
    const auditPath = join(ROOT, 'data', 'photo-audit.json');
    if (existsSync(auditPath)) {
      const audit = JSON.parse(readFileSync(auditPath, 'utf8'));
      for (const item of audit.confirmedForeign || []) {
        const pid = item.photo?.photoId;
        const ph = pid != null ? db.prepare('SELECT id, car_id, url, attr_source FROM photos WHERE id=?').get(pid) : null;
        if (!ph) continue;
        const belongs = String(item.belongsTo || '').trim();
        const targetId = /^RE-\d{4}-\d+$/.test(belongs) ? curByReg.get(belongs) : null;
        const dup = targetId ? db.prepare('SELECT id FROM photos WHERE car_id=? AND url=?').get(targetId, ph.url) : null;
        if (targetId && targetId !== ph.car_id && !dup) {
          movePhoto(ph.id, ph.car_id, targetId, `визуальный аудит: ${item.reason}`);
          report.auditMoved = (report.auditMoved || 0) + 1;
        } else {
          if (hideIfPossible(ph.id, ph.car_id, `чужое фото (визуальный аудит): ${item.reason}`)) report.auditHidden = (report.auditHidden || 0) + 1;
        }
      }
    }
    // Ручные проверенные исправления (визуально подтверждённые)
    const MANUAL_FIXES = [
      { photoId: 3410, toRegistry: 'RE-1977-677', reason: 'визуально: на фото номер Б5484БШ (та же машина на pm-7325), в карточке Н 591 ХЕ 29 фото чужое' },
    ];
    for (const fx of MANUAL_FIXES) {
      const ph = db.prepare('SELECT id, car_id, url FROM photos WHERE id=?').get(fx.photoId);
      const targetId = curByReg.get(fx.toRegistry);
      if (!ph || !targetId || targetId === ph.car_id) continue;
      if (db.prepare('SELECT id FROM photos WHERE car_id=? AND url=?').get(targetId, ph.url)) continue;
      movePhoto(ph.id, ph.car_id, targetId, fx.reason);
      report.manualFixed = (report.manualFixed || 0) + 1;
    }

    // --- 3. Сильная OCR-проверка: чужие номера на карточках ---
    // Пластины всех текущих карточек (только правдоподобные форматы)
    const byPlate = new Map(); // canon -> [carId]
    for (const c of curCars.values()) {
      const p = canonPlate(c.plate);
      if (!isValidPlate(p)) continue;
      if (!byPlate.has(p)) byPlate.set(p, []);
      byPlate.get(p).push(c.id);
    }
    const allVisible = db.prepare('SELECT id, car_id, url, attr_source FROM photos WHERE COALESCE(hidden,0)=0').all();
    for (const ph of allVisible) {
      const car = curCars.get(ph.car_id);
      if (!car) continue;
      const own = canonPlate(car.plate);
      if (!isValidPlate(own)) continue;
      const cs = candidatesOf(ph.id);
      if (!cs.length) continue;
      // Если хотя бы один прочитанный номер близок к номеру карточки — фото не трогаем
      if (cs.some(c => lev(c, own) <= 2)) continue;
      const exactTargets = new Set();
      const nearTargets = new Set();
      for (const c of cs) {
        const list = byPlate.get(c);
        if (list) for (const id of list) if (id !== car.id) exactTargets.add(id);
      }
      const primary = canonPlate(ocrMap[String(ph.id)] || '');
      if (isPlausibleOcr(primary)) {
        const tryNear = (p2) => {
          if (p2 === own) return;
          const list = byPlate.get(p2);
          if (list) for (const id of list) if (id !== car.id) nearTargets.add(id);
        };
        tryNear(primary);
        for (const e of edits1(primary)) tryNear(e);
      }
      let targetId = null, exact = false;
      if (exactTargets.size === 1) { targetId = [...exactTargets][0]; exact = true; }
      else if (exactTargets.size === 0 && nearTargets.size === 1) { targetId = [...nearTargets][0]; exact = false; }
      else if (exactTargets.size > 1 || nearTargets.size > 1) continue;
      else continue;
      const target = curCars.get(targetId);
      if (!target) continue;
      const targetPlate = canonPlate(target.plate);
      const dupUrl = db.prepare('SELECT id FROM photos WHERE car_id=? AND url=?').get(targetId, ph.url);
      const txt = ocrMap[String(ph.id)] || cs[0];
      if (exact && !dupUrl && ph.attr_source !== 'human') {
        movePhoto(ph.id, car.id, targetId,
          `фото #${ph.id} перенесено в ${target.registry_no}: OCR «${txt}» точно совпал с номером карточки`);
        report.exactOcrMoved++;
        continue;
      }
      // иначе только помечаем спорным; скрываем, если у карточки есть другие видимые фото
      const reason = `OCR номер «${txt}» не совпадает с номером карточки (${car.plate}); возможно, ${target.registry_no} (${target.plate})`;
      if (hideIfPossible(ph.id, car.id, reason)) report.nearOcrDisputed++;
      else report.nearOcrDisputedOnly = (report.nearOcrDisputedOnly || 0) + 1;
      jsonl({ action: 'near_ocr_disputed', photo_id: ph.id, car: car.id, target: targetId, ocr: txt });
    }

    // --- 4. Безопасная дедупликация внутри карточки ---
    const visibleRows = db.prepare('SELECT id, car_id, url, phash, position, attr_source, disputed FROM photos WHERE COALESCE(hidden,0)=0 ORDER BY car_id, position, id').all();
    const byCar = new Map();
    for (const r of visibleRows) {
      if (!byCar.has(r.car_id)) byCar.set(r.car_id, []);
      byCar.get(r.car_id).push(r);
    }
    const md5Cache = new Map();
    const fileSize = (url) => { try { return statSync(join(ROOT, 'public', url)).size; } catch { return 0; } };
    const md5Of = (url) => {
      if (md5Cache.has(url)) return md5Cache.get(url);
      let h = null;
      try {
        h = createHash('md5').update(readFileSync(join(ROOT, 'public', url))).digest('hex');
      } catch {}
      md5Cache.set(url, h);
      return h;
    };
    const ham = (a, b) => {
      try {
        let x = BigInt('0x' + a) ^ BigInt('0x' + b); let n = 0;
        while (x) { n += Number(x & 1n); x >>= 1n; }
        return n;
      } catch { return 99; }
    };
    const rank = (p) => [
      p.attr_source === 'human' ? 1 : 0,
      p.disputed ? 0 : 1,
      fileSize(p.url),
      -p.position,
      -p.id,
    ];
    const better = (a, b) => {
      const ra = rank(a), rb = rank(b);
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i];
      return false;
    };
    const hideDup = db.prepare("UPDATE photos SET hidden=1, hidden_reason=? WHERE id=?");
    const crossReported = new Set();
    for (const [carId, list] of byCar) {
      if (list.length < 2) continue;
      const reg = curCars.get(carId)?.registry_no;
      const kept = [];
      const groups = new Map();
      for (const p of list) {
        const md5 = p.url.startsWith('/images/') ? md5Of(p.url) : null;
        const key = md5 ? 'm:' + md5 : null;
        if (key) {
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(p);
        }
      }
      let hiddenHere = 0;
      let visibleCount = list.length;
      for (const [key, grp] of groups) {
        if (grp.length < 2) continue;
        let keep = grp[0];
        for (const p of grp) if (better(p, keep)) keep = p;
        for (const p of grp) {
          if (p.id === keep.id) continue;
          if (visibleCount <= 1) break;
          if (!DRY) hideDup.run(`дубликат фото в карточке (MD5 ${key.slice(2, 10)}), оставлен #${keep.id}`, p.id);
          log('update', 'photo.hidden', carId, reg, '0', '1', `фото #${p.id} скрыто: дубликат #${keep.id} в этой же карточке`);
          jsonl({ action: 'hide_within_dup', photo_id: p.id, kept: keep.id, car: carId, md5: key.slice(2) });
          hiddenHere++; visibleCount--;
        }
      }
      // pHash: почти одинаковые кадры в этой же карточке (Hamming <= 2)
      const remaining = list.filter(p => !DRY ? !db.prepare('SELECT hidden FROM photos WHERE id=?').get(p.id)?.hidden : true);
      const used = new Set();
      for (let i = 0; i < remaining.length; i++) {
        const a = remaining[i];
        if (!a.phash || used.has(a.id)) continue;
        for (let j = i + 1; j < remaining.length; j++) {
          const b = remaining[j];
          if (!b.phash || used.has(b.id)) continue;
          if (ham(a.phash, b.phash) > 2) continue;
          if (visibleCount <= 1) break;
          const keep = better(a, b) ? a : b;
          const drop = keep === a ? b : a;
          if (!DRY) hideDup.run(`похожий кадр в карточке (pHash), оставлен #${keep.id}`, drop.id);
          log('update', 'photo.hidden', carId, reg, '0', '1', `фото #${drop.id} скрыто: похожий кадр #${keep.id} в этой же карточке`);
          jsonl({ action: 'hide_within_phash', photo_id: drop.id, kept: keep.id, car: carId });
          used.add(drop.id); hiddenHere++; visibleCount--;
        }
      }
      report.withinCardHidden += hiddenHere;
    }

    // --- 5. Межкарточные точные дубли (MD5): только отчёт и спорная метка ---
    const urlMd5 = new Map();
    for (const r of db.prepare("SELECT id, car_id, url, attr_source FROM photos WHERE COALESCE(hidden,0)=0 AND url LIKE '/images/%'").all()) {
      const md5 = md5Of(r.url);
      if (!md5) continue;
      if (!urlMd5.has(md5)) urlMd5.set(md5, []);
      urlMd5.get(md5).push(r);
    }
    const markDisputed = db.prepare('UPDATE photos SET disputed=1, disputed_reason=?, disputed_at=? WHERE id=?');
    for (const [md5, arr] of urlMd5) {
      const cars = new Set(arr.map(x => x.car_id));
      if (cars.size < 2) continue;
      report.crossCardDuplicates.push({ md5, photos: arr.map(x => ({ id: x.id, car: curCars.get(x.car_id)?.registry_no })) });
      for (const p of arr) {
        if (p.attr_source === 'human' && crossReported.has(p.id)) continue;
        if (!DRY) markDisputed.run(`одинаковое фото есть в другой карточке (MD5 ${md5.slice(0, 10)})`, TS, p.id);
        crossReported.add(p.id);
        jsonl({ action: 'mark_cross_card_dup', photo_id: p.id, car: p.car_id, md5 });
      }
    }

    // --- 5b. Карточки из снимка 24.12 без видимых фото после переносов ---
    // Возвращаем одну из их исходных фотографий в карточку как спорную,
    // чтобы карточка не осталась пустой. Ничего не удаляем.
    const snapPhotoByCar = new Map();
    for (const sp of snapPhotos) {
      const oldMapped = mappedCarOfOldPhoto(sp);
      if (!oldMapped) continue;
      if (!snapPhotoByCar.has(oldMapped)) snapPhotoByCar.set(oldMapped, []);
      snapPhotoByCar.get(oldMapped).push(sp.id);
    }
    report.emptyCardRestores = 0;
    for (const [tgtCar, pids] of snapPhotoByCar) {
      const visNow = db.prepare('SELECT COUNT(*) c FROM photos WHERE car_id=? AND COALESCE(hidden,0)=0').get(tgtCar).c;
      if (visNow > 0) continue;
      // исчезли ли фото из-за переносов?
      for (const pid of pids) {
        const ph = db.prepare('SELECT id, car_id, url, hidden FROM photos WHERE id=?').get(pid);
        if (!ph || ph.car_id === tgtCar) continue;
        const otherVis = db.prepare('SELECT COUNT(*) c FROM photos WHERE car_id=? AND COALESCE(hidden,0)=0').get(ph.car_id).c;
        if (!ph.hidden && otherVis <= 1) continue;
        const otherReg = curCars.get(ph.car_id)?.registry_no;
        const reason = `фото оставлено/возвращено в карточку, чтобы она не была пустой; вероятно, относится к ${otherReg}`;
        if (!DRY) {
          db.prepare('UPDATE photos SET car_id=?, hidden=0, hidden_reason=NULL, disputed=1, disputed_reason=?, disputed_at=? WHERE id=?')
            .run(tgtCar, reason, TS, pid);
          log('update', 'photo.car_id', tgtCar, curCars.get(tgtCar)?.registry_no, ph.car_id, tgtCar, reason);
        }
        jsonl({ action: 'restore_to_avoid_empty_card', photo_id: pid, to: tgtCar, from: ph.car_id });
        report.emptyCardRestores++;
        break;
      }
    }

    // --- 6. Битые файлы: скрыть, если есть другое видимое фото ---
    const allVis = db.prepare('SELECT id, car_id, url FROM photos WHERE COALESCE(hidden,0)=0').all();
    const visCount = new Map();
    for (const r of allVis) visCount.set(r.car_id, (visCount.get(r.car_id) || 0) + 1);
    for (const r of allVis) {
      if (!r.url.startsWith('/images/')) continue;
      if (existsSync(join(ROOT, 'public', r.url))) continue;
      if ((visCount.get(r.car_id) || 0) > 1) {
        if (!DRY) hideDup.run('файл фото отсутствует', r.id);
        log('update', 'photo.hidden', r.car_id, curCars.get(r.car_id)?.registry_no, '0', '1', `фото #${r.id} скрыто: файл отсутствует`);
        report.hiddenBroken++;
        visCount.set(r.car_id, visCount.get(r.car_id) - 1);
      }
    }

    // --- 7. sqlite_sequence ---
    if (!DRY) {
      const maxId = db.prepare('SELECT COALESCE(MAX(id),0) m FROM photos').get().m;
      const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='photos'").get();
      if (seq) db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='photos'").run(Math.max(seq.seq, maxId));
      else db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('photos', ?)").run(maxId);
      db.exec('COMMIT');
    }
  } catch (e) {
    if (!DRY) { try { db.exec('ROLLBACK'); } catch {} }
    throw e;
  }

  // --- Итоги ---
  const stats = db.prepare(`SELECT
      (SELECT COUNT(*) FROM cars) cars,
      (SELECT COUNT(*) FROM photos) photos,
      (SELECT COUNT(*) FROM photos WHERE COALESCE(hidden,0)=0) visible,
      (SELECT COUNT(*) FROM cars WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.car_id=cars.id AND COALESCE(p.hidden,0)=0)) cars_no_visible_photo,
      (SELECT COUNT(*) FROM photos WHERE disputed=1) disputed`).get();
  report.dryRun = DRY;
  report.finishedAt = new Date().toISOString();
  report.stats = { ...stats };
  if (!DRY) writeFileSync(join(ROOT, 'data', 'photo-registry-repair.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ dryRun: DRY, ...report, crossCardDuplicates: report.crossCardDuplicates.length }, null, 2));
  db.close(); snap.close();
}

if (import.meta.url === `file://${process.argv[1]}`) main();
