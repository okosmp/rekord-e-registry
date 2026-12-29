import { getCar, updateCar } from './store.mjs';
import { all } from './db.mjs';
import { fetchPhotoBuffer, recognizeColorLocal, recognizeColorByUrlLocal } from './collectors/color.mjs';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

const LOG = join(ROOT, 'data', 'color-batch.log');
mkdirSync(join(ROOT, 'data'), { recursive: true });

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG, line + '\\n'); } catch {}
}

const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1]) || 0;
const dryRun = process.argv.includes('--dry-run');

const includeUnknown = true;

const where = "WHERE (c.color_simple IS NULL OR c.color_simple = '' OR c.color_simple = 'неизвестно' OR c.color_source = 'ai')";

const rows = all(`SELECT c.id FROM cars c ${where} ORDER BY c.id`);
log(`Всего машин для распознавания: ${rows.length} (без цвета + неизвестно)`);

let done = 0, ok = 0, fail = 0, skip = 0;
for (const r of rows) {
  if (limit && done >= limit) break;
  done++;
  const car = getCar(r.id);
  if (!car || !car.photos || !car.photos.length) { skip++; log(`${car?.registry_no || r.id}: нет фото, пропуск`); continue; }
  try {
  const photos = car.photos || [];
  const votes = [];
  for (const photo of photos) {
    let color = null;
    try {
      try {
        const { buffer, mime } = await fetchPhotoBuffer(photo.url);
        color = await recognizeColorLocal(buffer, mime);
      } catch (e1) {
        if (/^https?:\/\//i.test(photo.url)) {
          color = await recognizeColorByUrlLocal(photo.url);
        } else {
          throw e1;
        }
      }
    } catch (e) {
      color = 'неизвестно';
    }
    if (color && color !== 'неизвестно') votes.push(color);
  }
  // majority vote
  let color = null;
  if (votes.length) {
    const counts = {};
    for (const v of votes) counts[v] = (counts[v] || 0) + 1;
    color = Object.keys(counts).reduce((a, b) => counts[a] >= counts[b] ? a : b);
  }
  if (!color) {
    skip++;
    log(`${car.registry_no}: цвет не распознан`);
    continue;
  }
    if (dryRun) {
      log(`${car.registry_no}: ${color} (dry-run)`);
      ok++;
      continue;
    }
    const res = updateCar(car.id, { color_simple: color, color_source: 'local' }, { note: 'Цвет распознан локально по фото (OpenCV)' });
    if (res) { ok++; log(`${car.registry_no}: ${color}`); }
    else { fail++; log(`${car.registry_no}: не удалось сохранить`); }
  } catch (err) {
    fail++;
    log(`${car.registry_no}: ОШИБКА ${err.message}`);
  }
  await sleep(250);
}

log(`Готово: обработано=${done}, распознано=${ok}, ошибок=${fail}, пропусков=${skip}`);
