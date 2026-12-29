import { getCar, updateCar } from './store.mjs';
import { all } from './db.mjs';
import { fetchPhotoBuffer } from './collectors/color.mjs';
import { recognizeSeriesLocal, recognizeSeriesByUrlLocal } from './collectors/series.mjs';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

const LOG = join(ROOT, 'data', 'series-batch.log');
const REPORT = join(ROOT, 'data', 'series-report.json');
mkdirSync(join(ROOT, 'data'), { recursive: true });

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG, line + '\n'); } catch {}
}

const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1]) || 0;
const dryRun = process.argv.includes('--dry-run');
const apply = process.argv.includes('--apply');

const rows = all(`SELECT c.id FROM cars c WHERE (c.series_source IS NULL OR c.series_source NOT IN ('manual','human')) ORDER BY c.id`);
log(`Всего машин для распознавания: ${rows.length}`);

const entries = [];
let done = 0, weak = 0, verified = 0, unknown = 0, skip = 0, fail = 0;
for (const r of rows) {
  if (limit && done >= limit) break;
  done++;
  const car = getCar(r.id);
  if (!car || !car.photos || !car.photos.length) { skip++; log(`${car?.registry_no || r.id}: нет фото, пропуск`); continue; }
  try {
    const photos = car.photos || [];
    const votes = [];
    for (const photo of photos) {
      let cls = 'неизвестно';
      try {
        try {
          const { buffer, mime } = await fetchPhotoBuffer(photo.url);
          cls = await recognizeSeriesLocal(buffer, mime);
        } catch (e1) {
          if (/^https?:\/\//i.test(photo.url)) {
            cls = await recognizeSeriesByUrlLocal(photo.url);
          } else {
            throw e1;
          }
        }
      } catch (e) {
        cls = 'неизвестно';
      }
      if (cls === 'E1' || cls === 'E2') votes.push(cls);
    }
    let pred = 'неизвестно';
    let confident = false;
    if (votes.length) {
      const counts = {};
      for (const v of votes) counts[v] = (counts[v] || 0) + 1;
      pred = Object.keys(counts).reduce((a, b) => counts[a] >= counts[b] ? a : b);
      confident = votes.every((v) => v === pred);
    }
    const before = car.series;
    let status = 'verified';
    let reason = '';
    if (pred === 'неизвестно') {
      status = 'weak';
      reason = 'модель не уверена';
      unknown++;
    } else if (pred !== before) {
      status = 'weak';
      reason = `модель предлагает ${pred}`;
      weak++;
    } else {
      verified++;
      if (confident && apply && !dryRun) {
        try { updateCar(car.id, { series_source: 'local' }, { note: 'Серия подтверждена моделью (E1/E2)' }); } catch {}
      }
    }
    if (status === 'weak') {
      entries.push({ registryNo: car.registry_no, before, pred, conf: null, reason });
    }
  } catch (err) {
    fail++;
    log(`${car.registry_no}: ОШИБКА ${err.message}`);
  }
  await sleep(100);
}

const report = { generatedAt: new Date().toISOString(), entries };
try { writeFileSync(REPORT, JSON.stringify(report, null, 2)); } catch {}
log(`Готово: обработано=${done}, weak=${weak}, verified=${verified}, unknown=${unknown}, пропусков=${skip}, ошибок=${fail}`);