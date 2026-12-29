import { getCar, updateCar } from './store.mjs';
import { all } from './db.mjs';
import { fetchPhotoBuffer } from './collectors/color.mjs';
import { appendFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

const LOG = join(ROOT, 'data', 'year-batch.log');
const PROGRESS = join(ROOT, 'data', 'year-progress.jsonl');
mkdirSync(join(ROOT, 'data'), { recursive: true });

const BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const MODEL = process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { appendFileSync(LOG, line + '\n'); } catch {}
}

const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1]) || 0;
const dryRun = process.argv.includes('--dry-run');
const resume = process.argv.includes('--resume');

// уже обработанные
const doneIds = new Set();
if (resume && existsSync(PROGRESS)) {
  for (const line of readFileSync(PROGRESS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { doneIds.add(JSON.parse(line).id); } catch {}
  }
  log(`Resume: уже обработано ${doneIds.size}`);
}

async function classifyYear(photoUrl) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY не задан');
  let urlForApi = photoUrl;
  if (photoUrl.startsWith('/')) {
    const { buffer, mime } = await fetchPhotoBuffer(photoUrl);
    urlForApi = `data:${mime};base64,${buffer.toString('base64')}`;
  }
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'На фото Opel Rekord поколения E. Определи серию: E1 (1977-1982, одиночные прямоугольные фары, узкая решётка) или E2 (1983-1986, сдвоенные фары, широкая решётка). Ответь ОДНИМ токеном: E1 или E2. Если не уверен — ответь UNKNOWN.' },
          { type: 'image_url', image_url: { url: urlForApi } },
        ],
      }],
      max_tokens: 5,
      temperature: 0,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI ${res.status}: ${text.slice(0, 200)}`);
  }
  const json = await res.json();
  const content = (json?.choices?.[0]?.message?.content || '').trim().toUpperCase();
  const tok = content.match(/E[12]|UNKNOWN/);
  return tok ? tok[0] : 'UNKNOWN';
}

const rows = all(`SELECT c.id FROM cars c WHERE c.year_confidence='low' ORDER BY c.id`);
log(`Всего low-confidence: ${rows.length}`);

let done = 0, verified = 0, mismatch = 0, unknown = 0, skip = 0, fail = 0;
for (const r of rows) {
  if (limit && done >= limit) break;
  if (doneIds.has(r.id)) { skip++; continue; }
  done++;
  const car = getCar(r.id);
  if (!car || !car.photos || !car.photos.length) { skip++; log(`${car?.registry_no || r.id}: нет фото, пропуск`); appendFileSync(PROGRESS, JSON.stringify({ id: r.id, status: 'no-photo' }) + '\n'); continue; }
  const photo = car.photos[0];
  let cls = 'UNKNOWN';
  try {
    cls = await classifyYear(photo.url);
  } catch (err) {
    fail++;
    log(`${car.registry_no}: ОШИБКА ${err.message}`);
    appendFileSync(PROGRESS, JSON.stringify({ id: r.id, status: 'error', error: err.message }) + '\n');
    await sleep(1000);
    continue;
  }
  const recorded = car.series;
  const aiSeries = cls === 'E1' ? 'E1' : (cls === 'E2' ? 'E2' : null);

  if (aiSeries === null) {
    unknown++;
    log(`${car.registry_no}: AI не уверен (${cls}), серия ${recorded} — оставляем low`);
    appendFileSync(PROGRESS, JSON.stringify({ id: r.id, status: 'unknown', recorded, ai: cls }) + '\n');
  } else if (aiSeries === recorded) {
    verified++;
    if (!dryRun) {
      updateCar(car.id, { year_confidence: 'high' }, { note: 'Год подтверждён по фото (AI: ' + aiSeries + ')' });
    }
    log(`${car.registry_no}: подтверждено ${aiSeries} (было ${recorded})${dryRun ? ' (dry-run)' : ''}`);
    appendFileSync(PROGRESS, JSON.stringify({ id: r.id, status: 'verified', series: recorded }) + '\n');
  } else {
    mismatch++;
    log(`${car.registry_no}: НЕСОВПАДЕНИЕ recorded=${recorded} ai=${aiSeries} — требуется ручная проверка`);
    appendFileSync(PROGRESS, JSON.stringify({ id: r.id, status: 'mismatch', recorded, ai: aiSeries }) + '\n');
  }
  await sleep(400);
}

log(`Готово: обработано=${done}, подтверждено=${verified}, несовпадений=${mismatch}, неизвестно=${unknown}, пропусков=${skip}, ошибок=${fail}`);