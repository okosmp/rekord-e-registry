#!/usr/bin/env node
// Восстановление реестра фото на состояние 24.12 (снимок rekord-current.zip)
// с сохранением проверенных исправлений и безопасной чисткой дублей.
//
// Что делает:
//  1. Делает резервную копию базы (VACUUM INTO).
//  2. Возвращает фото и привязки из снимка 24.12; любые более поздние
//     переносы требуют отдельного ручного подтверждения.
//  3. Удалённые (объединённые) карточки заменяет на карточку-получатель.
//  4. Лишние фото, добавленные 27–28.12, скрывает (не удаляет).
//  5. OCR используется только для диагностики; автоматических переносов по OCR нет.
//  6. Скрывает дубликаты внутри карточки (MD5 / pHash), не удаляя строки и
//     не оставляя карточку без видимых фото. Межкарточные дубли — только спорные.
//
// Запуск: node scripts/repair-photo-registry.mjs (dry-run); изменения только с --apply
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name) => { const i = args.indexOf(name); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };
const DB_PATH = resolve(getArg('--db') || join(ROOT, 'data', 'rekord.db'));
const SNAP_DB = resolve(getArg('--snapshot') || join(ROOT, 'tmp', 'zipdb', 'rekord.db'));
const ZIP_PATH = join(ROOT, 'rekord-current.zip');
const DRY = !args.includes('--apply');
const TS = new Date().toISOString();
const BATCH = 'photo-registry-repair-' + TS.replace(/[-:.TZ]/g, '').slice(0, 14);

function ensureSnapshot() {
  if (existsSync(SNAP_DB)) return;
  if (DRY) throw new Error('DRY-RUN: снимок не найден в tmp/zipdb/rekord.db. Dry-run не извлекает архив и не создаёт файлы; подготовьте снимок отдельно или запускайте --apply только после отдельного разрешения.');
  if (!existsSync(ZIP_PATH)) throw new Error('snapshot archive not found: ' + ZIP_PATH);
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
  const db = DRY ? new DatabaseSync(DB_PATH, { readOnly: true }) : new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 30000;');
  const snap = new DatabaseSync(SNAP_DB, { readOnly: true });

  // --- бэкап ---
  const bak = join(ROOT, 'data', 'backups', `auto-photo-restore-${TS.replace(/[-:.TZ]/g, '').slice(0, 14)}.db`);
  if (!DRY) {
    mkdirSync(join(ROOT, 'data', 'backups'), { recursive: true });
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
  // Все переносы после снимка 24.12 требуют отдельного ручного подтверждения.
  const log = (action, field, carId, reg, oldValue, newValue, note) => {
    if (DRY) return;
    db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                VALUES (?,?,?,?,?,?,?,?,?)`).run(TS, carId, reg, action, field,
      oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue), note, BATCH);
  };
  const jsonlBuffer = [];
  const jsonl = (obj) => { if (!DRY) jsonlBuffer.push(JSON.stringify({ ts: TS, ...obj })); };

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
    ownershipConflicts: [], newPhotosForReview: [], keptNewPhotos: 0,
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
    // Существующие строки не перепривязываем и не раскрываем автоматически:
    // снимок 24.12 — источник сравнения, а не разрешение перезаписать текущую историю.

    for (const sp of snapPhotos) {
      const targetCar = mappedCarOfOldPhoto(sp);
      if (!targetCar) { report.restoredRowsSkippedNoFile.push({ id: sp.id, reason: 'no car' }); continue; }
      const cp = curPhotos.get(sp.id);
      if (cp) {
        const localUrl = cp.url || resolveLocalUrl(sp.id, sp.url, oldUrlToCurrent) || sp.url;
        if (cp.car_id !== targetCar) {
          report.ownershipConflicts.push({
            id: sp.id,
            registryAtSnapshot: snapCars.get(sp.car_id)?.registry_no || null,
            expectedCarId: targetCar,
            currentCarId: cp.car_id,
            currentRegistry: curCars.get(cp.car_id)?.registry_no || null,
            note: 'не менять автоматически: требуется подтверждение принадлежности'
          });
        }
        if (!localUrl.startsWith('/images/') || !existsSync(join(ROOT, 'public', localUrl))) {
          report.skippedNoFile.push({ id: sp.id, car: curCars.get(cp.car_id)?.registry_no, url: localUrl, reason: 'baseline photo file missing' });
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
            sp.attr_source ?? null, sp.hidden ?? 0, sp.hidden_reason ?? null);
          log('create', 'photo', targetCar, curCars.get(targetCar)?.registry_no, null, localUrl,
            `фото #${sp.id} возвращено из снимка 24.12`);
          jsonl({ action: 'restore_row', photo_id: sp.id, car: targetCar, url: localUrl });
        }
        report.restoredRows++;
      }
    }

    // --- 2. Новые фото после снимка: только список на проверку.
    // Сам факт отсутствия в snapshot не доказывает, что фото ошибочное.
    for (const cp of curPhotos.values()) {
      if (snapPhotoIds.has(cp.id)) continue;
      report.newPhotosForReview.push({
        id: cp.id,
        carId: cp.car_id,
        registry: curCars.get(cp.car_id)?.registry_no || null,
        url: cp.url,
        hidden: cp.hidden ?? 0,
        disputed: cp.disputed ?? 0
      });
    }

    // --- 2b. Визуально подтверждённые чужие фото (photo-audit.json) ---
    const visibleByCar = new Map();
    for (const r of db.prepare('SELECT id, car_id FROM photos WHERE COALESCE(hidden,0)=0').all()) {
      if (!visibleByCar.has(r.car_id)) visibleByCar.set(r.car_id, []);
      visibleByCar.get(r.car_id).push(r.id);
    }
    const movePhoto = (phId, fromCar, targetId, note) => {
      // Проверка старого car_id
      const ph = db.prepare('SELECT id, car_id, hidden, disputed FROM photos WHERE id=?').get(phId);
      if (!ph) return { ok: false, reason: 'photo not found' };
      if (ph.car_id !== fromCar) return { ok: false, reason: 'car_id mismatch: expected ' + fromCar + ', got ' + ph.car_id };
      // Проверка существования целевой карточки
      if (!curCars.has(targetId)) throw new Error('target car not found: ' + targetId);
      // Защита от повторного применения
      if (ph.car_id === targetId) return { ok: false, reason: 'already in target' };
      // Не переносить скрытые/спорные фотографии автоматически
      if (ph.hidden === 1 || ph.disputed === 1) return { ok: false, reason: 'hidden or disputed' };
      if (!DRY) {
        const res = db.prepare('UPDATE photos SET car_id=? WHERE id=?').run(targetId, phId);
        if (res.changes !== 1) throw new Error('expected 1 changed row for move ' + phId + ', got ' + res.changes);
      }
      log('update', 'photo.car_id', fromCar, curCars.get(fromCar)?.registry_no, fromCar, targetId, note);
      jsonl({ action: 'move_verified', photo_id: phId, from: fromCar, to: targetId, note });
      const a = visibleByCar.get(fromCar) || []; visibleByCar.set(fromCar, a.filter(x => x !== phId));
      const b = visibleByCar.get(targetId) || []; b.push(phId); visibleByCar.set(targetId, b);
      return { ok: true };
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
          const mr = movePhoto(ph.id, ph.car_id, targetId, `визуальный аудит: ${item.reason}`);
          if (mr.ok) report.auditMoved = (report.auditMoved || 0) + 1;
          else { report.manualReviewQueue = report.manualReviewQueue || []; report.manualReviewQueue.push({ photo_id: ph.id, car_id: ph.car_id, reason: item.reason, belongs, skip: mr.reason }); }
        } else if (!targetId) {
          // Целевая карточка не найдена: не скрывать автоматически, отправить в ручную очередь.
          report.manualReviewQueue = report.manualReviewQueue || [];
          report.manualReviewQueue.push({ photo_id: ph.id, car_id: ph.car_id, reason: item.reason, belongs: belongs });
        } else if (dup) {
          // Дубликат в целевой карточке: не скрывать, только отчёт.
          report.duplicateInTarget = report.duplicateInTarget || [];
          report.duplicateInTarget.push({ photo_id: ph.id, target: belongs, existing: dup.id });
        } else {
          // targetId === ph.car_id: уже в правильной карточке, ничего не делать.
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
      const mr = movePhoto(ph.id, ph.car_id, targetId, fx.reason);
      if (mr.ok) report.manualFixed = (report.manualFixed || 0) + 1;
      else { report.manualReviewQueue = report.manualReviewQueue || []; report.manualReviewQueue.push({ photo_id: ph.id, car_id: ph.car_id, reason: fx.reason, belongs: fx.toRegistry, skip: mr.reason }); }
    }

    // OCR-кандидаты не изменяют привязки и видимость автоматически.
    // Их следует разбирать отдельно; точный OCR сам по себе не доказывает принадлежность фото.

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
      // pHash-похожие кадры только фиксируем для проверки.
      // Даже Hamming <= 2 не доказывает, что это один и тот же кадр.
      const remaining = list;
      const used = new Set();
      for (let i = 0; i < remaining.length; i++) {
        const a = remaining[i];
        if (!a.phash) continue;
        for (let j = i + 1; j < remaining.length; j++) {
          const b = remaining[j];
          if (!b.phash) continue;
          const distance = ham(a.phash, b.phash);
          if (distance <= 2) report.similarWithinCard = (report.similarWithinCard || []).concat([{
            car: reg, photoA: a.id, photoB: b.id, hamming: distance,
            note: 'только кандидат; автоматически не скрывать'
          }]);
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
    // Cross-card MD5 dedup: только отчёт, не помечать автоматически.
    // Точное совпадение файлов не доказывает, что нужно терять источник.
    for (const [md5, arr] of urlMd5) {
      const cars = new Set(arr.map(x => x.car_id));
      if (cars.size < 2) continue;
      report.crossCardDuplicates.push({ md5, photos: arr.map(x => ({ id: x.id, car: curCars.get(x.car_id)?.registry_no })) });
      for (const p of arr) {
        jsonl({ action: 'report_cross_card_dup', photo_id: p.id, car: p.car_id, md5 });
      }
    }

    // Пустая карточка не является основанием возвращать ей чужую фотографию.
    // Такие случаи остаются в отчёте для ручной проверки.

    // --- 6. Битые файлы: только отчёт. Отсутствие файла сейчас не доказывает,
    // что строку нужно скрыть: путь может восстановиться из архива/облака.
    const allVis = db.prepare('SELECT id, car_id, url FROM photos WHERE COALESCE(hidden,0)=0').all();
    for (const r of allVis) {
      if (!r.url.startsWith('/images/')) continue;
      if (!existsSync(join(ROOT, 'public', r.url))) {
        report.brokenFileCandidates = (report.brokenFileCandidates || []).concat([{
          id: r.id, registry: curCars.get(r.car_id)?.registry_no || null, url: r.url
        }]);
      }
    }

    // --- 7. sqlite_sequence ---
    if (!DRY) {
      const maxId = db.prepare('SELECT COALESCE(MAX(id),0) m FROM photos').get().m;
      const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='photos'").get();
      if (seq) db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='photos'").run(Math.max(seq.seq, maxId));
      else db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('photos', ?)").run(maxId);
      db.exec('COMMIT');
      // Flush buffered JSONL after successful COMMIT
      if (!DRY && jsonlBuffer.length) {
        appendFileSync(join(dirname(DB_PATH), 'photo-registry-repair-log.jsonl'), jsonlBuffer.join('\n') + '\n');
      }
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
