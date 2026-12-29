#!/usr/bin/env node
// Безопасная очистка карточек от дубликатов фото.
//
// Правила (см. docs/PHOTO-DEDUP.md):
//  - по умолчанию dry-run; изменения только с --apply;
//  - перед изменениями — VACUUM INTO в data/backups/;
//  - строки НЕ удаляются: дубликат скрывается (hidden=1, hidden_reason);
//  - автоматически чистятся только дубликаты ВНУТРИ одной карточки
//    (одинаковые байты MD5 или pHash с расстоянием Хэмминга <= 2);
//  - человекоподтверждённые фото (attr_source='human') не скрываются;
//  - последнее видимое фото карточки не скрывается никогда;
//  - межкарточные дубли не двигаются и не скрываются: попадают в отчёт
//    data/photo-dedup-safe-report.json (можно пометить спорными --mark-cross).
//
// Запуск: node scripts/photo-dedup-safe.mjs [--apply] [--mark-cross]
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DB_PATH = join(ROOT, 'data', 'rekord.db');
const APPLY = process.argv.includes('--apply');
const MARK_CROSS = process.argv.includes('--mark-cross');
const TS = new Date().toISOString();
const BATCH = 'safe-photo-dedup-' + TS.replace(/[-:.TZ]/g, '').slice(0, 14);

function ham(a, b) {
  try {
    let x = BigInt('0x' + a) ^ BigInt('0x' + b), n = 0;
    while (x) { n += Number(x & 1n); x >>= 1n; }
    return n;
  } catch { return 99; }
}
const fileSize = (url) => { try { return statSync(join(ROOT, 'public', url)).size; } catch { return 0; } };
const md5Cache = new Map();
function md5Of(url) {
  if (md5Cache.has(url)) return md5Cache.get(url);
  let h = null;
  try { h = createHash('md5').update(readFileSync(join(ROOT, 'public', url))).digest('hex'); } catch {}
  md5Cache.set(url, h);
  return h;
}
const rank = (p) => [
  p.attr_source === 'human' ? 1 : 0,
  p.disputed ? 0 : 1,
  fileSize(p.url),
  -p.position,
  -p.id,
];
function better(a, b) {
  const ra = rank(a), rb = rank(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i];
  return false;
}

function main() {
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 30000;');
  if (APPLY) {
    mkdirSync(join(ROOT, 'data', 'backups'), { recursive: true });
    const bak = join(ROOT, 'data', 'backups', `auto-dedup-${TS.replace(/[-:.TZ]/g, '').slice(0, 14)}.db`);
    if (existsSync(bak)) throw new Error('backup exists: ' + bak);
    db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
    console.log('backup:', bak);
  }

  const cars = new Map(db.prepare('SELECT id, registry_no FROM cars').all().map(r => [r.id, r.registry_no]));
  const log = (field, carId, oldV, newV, note) => {
    if (!APPLY) return;
    db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                VALUES (?,?,?,?,?,?,?,?,?)`).run(TS, carId, cars.get(carId) || null, 'update', field, oldV, newV, note, BATCH);
  };
  const jsonl = (o) => appendFileSync(join(ROOT, 'data', 'photo-dedup-safe-log.jsonl'), JSON.stringify({ ts: TS, ...o }) + '\n');
  const hide = db.prepare('UPDATE photos SET hidden=1, hidden_reason=? WHERE id=?');

  const report = {
    startedAt: TS, mode: APPLY ? 'apply' : 'dry-run', batch: BATCH,
    withinHiddenMd5: 0, withinHiddenPhash: 0, skippedHuman: 0, skippedLastPhoto: 0,
    crossCardGroups: [], crossDisputed: 0,
  };

  if (APPLY) db.exec('BEGIN');
  try {
    // --- внутри карточки: MD5 (одинаковые байты) ---
    const rows = db.prepare(`SELECT id, car_id, url, phash, position, attr_source, disputed
                             FROM photos WHERE COALESCE(hidden,0)=0 ORDER BY car_id, position, id`).all();
    const byCar = new Map();
    for (const r of rows) {
      if (!byCar.has(r.car_id)) byCar.set(r.car_id, []);
      byCar.get(r.car_id).push(r);
    }
    for (const [carId, list] of byCar) {
      if (list.length < 2) continue;
      let visible = list.length;
      const groups = new Map();
      for (const p of list) {
        if (!p.url.startsWith('/images/')) continue;
        const md5 = md5Of(p.url);
        if (md5) { if (!groups.has(md5)) groups.set(md5, []); groups.get(md5).push(p); }
      }
      const hiddenIds = new Set();
      for (const [md5, grp] of groups) {
        if (grp.length < 2) continue;
        let keep = grp[0];
        for (const p of grp) if (better(p, keep)) keep = p;
        for (const p of grp) {
          if (p.id === keep.id) continue;
          if (p.attr_source === 'human') { report.skippedHuman++; continue; }
          if (keep.attr_source !== 'human' && visible <= 1) { report.skippedLastPhoto++; continue; }
          if (visible <= 1) { report.skippedLastPhoto++; continue; }
          if (APPLY) hide.run(`дубликат фото в карточке (MD5 ${md5.slice(0, 10)}), оставлен #${keep.id}`, p.id);
          log('photo.hidden', carId, '0', '1', `фото #${p.id} скрыто: дубликат #${keep.id} в этой же карточке`);
          jsonl({ action: 'hide_md5', photo_id: p.id, kept: keep.id, car_id: carId, md5 });
          hiddenIds.add(p.id); report.withinHiddenMd5++; visible--;
        }
      }
      // --- внутри карточки: pHash (расстояние Хэмминга <= 2) ---
      const rest = list.filter(p => !hiddenIds.has(p.id));
      const used = new Set();
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (!a.phash || used.has(a.id)) continue;
        for (let j = i + 1; j < rest.length; j++) {
          const b = rest[j];
          if (!b.phash || used.has(b.id)) continue;
          if (ham(a.phash, b.phash) > 2) continue;
          const keep = better(a, b) ? a : b;
          const drop = keep === a ? b : a;
          if (drop.attr_source === 'human') { report.skippedHuman++; continue; }
          if (visible <= 1) { report.skippedLastPhoto++; break; }
          if (APPLY) hide.run(`похожий кадр в карточке (pHash), оставлен #${keep.id}`, drop.id);
          log('photo.hidden', carId, '0', '1', `фото #${drop.id} скрыто: похожий кадр #${keep.id} в этой же карточке`);
          jsonl({ action: 'hide_phash', photo_id: drop.id, kept: keep.id, car_id: carId });
          used.add(drop.id); report.withinHiddenPhash++; visible--;
        }
      }
    }

    // --- межкарточные дубли: только отчёт (и спорная метка по флагу) ---
    const cross = new Map();
    for (const r of db.prepare("SELECT id, car_id, url, attr_source FROM photos WHERE COALESCE(hidden,0)=0 AND url LIKE '/images/%'").all()) {
      const md5 = md5Of(r.url);
      if (!md5) continue;
      if (!cross.has(md5)) cross.set(md5, []);
      cross.get(md5).push(r);
    }
    const mark = db.prepare('UPDATE photos SET disputed=1, disputed_reason=?, disputed_at=? WHERE id=?');
    for (const [md5, arr] of cross) {
      if (new Set(arr.map(x => x.car_id)).size < 2) continue;
      report.crossCardGroups.push({
        md5,
        photos: arr.map(p => ({ photoId: p.id, carId: p.car_id, registryNo: cars.get(p.car_id), url: p.url })),
      });
      if (APPLY && MARK_CROSS) {
        for (const p of arr) {
          if (p.attr_source === 'human') continue;
          mark.run(`одинаковое фото есть в другой карточке (MD5 ${md5.slice(0, 10)})`, TS, p.id);
          report.crossDisputed++;
        }
      }
    }
    if (APPLY) db.exec('COMMIT');
  } catch (e) {
    if (APPLY) { try { db.exec('ROLLBACK'); } catch {} }
    throw e;
  }

  report.finishedAt = new Date().toISOString();
  if (APPLY) writeFileSync(join(ROOT, 'data', 'photo-dedup-safe-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  db.close();
}

main();
