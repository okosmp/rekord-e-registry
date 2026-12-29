#!/usr/bin/env node
// Проверка карточек с несколькими фото: не попали ли чужие машины.
// Для каждой карточки с 2+ фото запускает PaddleOCR по полному изображению,
// извлекает номер и сравнивает с номером карточки. Если OCR читает plate-like
// строку, не совпадающую с карточкой — помечает фото как спорное.
//
//   node scratchpad/check-misassigned.mjs [--limit=N] [--offset=N] [--dry-run]
//
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all, run } from '../server/db.mjs';

const args = process.argv.slice(2);
const value = (name, fb) => { const h = args.find(a => a.startsWith(`--${name}=`)); return h ? Number(h.split('=')[1]) : fb; };
const LIMIT = value('limit', 100);
const OFFSET = value('offset', 0);
const DRY = args.includes('--dry-run');
const CROPS = '/tmp/check-misassigned';
const LOG = join(ROOT, 'data', 'check-misassigned-log.jsonl');

function canonical(s) {
  return (s || '').toUpperCase().replace(/[^А-ЯЁІЇЄҐ0-9]/g, '');
}

function lev(a, b) {
  if (a === b) return 0;
  const m = b.length;
  let prev = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[m];
}

function ocrFullPhoto(photoPath) {
  if (!existsSync(photoPath)) return [];
  mkdirSync(CROPS, { recursive: true });
  const pin = join(CROPS, `full-${Date.now()}.json`);
  writeFileSync(pin, JSON.stringify([photoPath]));
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), pin], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  });
  if (res.status !== 0) return [];
  try {
    const po = JSON.parse(res.stdout || '{}');
    return po[photoPath] || [];
  } catch { return []; }
}

// Извлекает plate-like строки из текстов OCR (должны содержать и буквы и цифры)
function extractPlates(texts) {
  const plates = [];
  for (const t of texts) {
    const c = canonical(t);
    // plate-like: 6-10 символов, содержит и буквы и цифры, не слишком много букв подряд
    if (c.length >= 6 && c.length <= 10 && /[А-ЯЁІЇЄҐ]/.test(c) && /\d/.test(c)) {
      const digits = (c.match(/\d/g) || []).length;
      const letters = (c.match(/[А-ЯЁІЇЄҐ]/g) || []).length;
      // Номер: 2-6 цифр и 2-4 буквы
      if (digits >= 2 && digits <= 6 && letters >= 2 && letters <= 4) {
        plates.push(c);
      }
    }
  }
  return plates;
}

async function main() {
  const cars = all(
    `SELECT c.id, c.registry_no, c.plate FROM cars c
     WHERE c.plate IS NOT NULL AND trim(c.plate) <> ''
       AND c.source = 'platesmania'
       AND (SELECT count(*) FROM photos p WHERE p.car_id=c.id AND p.url LIKE '/images/platesmania/%') >= 2`,
  );
  const sample = cars.slice(OFFSET, OFFSET + LIMIT);
  console.log(`Карточек с 2+ фото: ${cars.length}, обрабатываем ${sample.length} (offset ${OFFSET})`);

  let checked = 0, mismatched = 0, ok = 0, noPlate = 0;
  for (const car of sample) {
    const photos = all("SELECT id, url FROM photos WHERE car_id=? AND url LIKE '/images/platesmania/%'", [car.id]);
    const goldCanon = canonical(car.plate);
    for (const ph of photos) {
      const photoPath = join(ROOT, 'public', ph.url);
      const texts = ocrFullPhoto(photoPath);
      const plates = extractPlates(texts);
      checked++;
      if (plates.length === 0) {
        noPlate++;
        const entry = { ts: new Date().toISOString(), car_id: car.id, registry_no: car.registry_no, gold: car.plate, photo_id: ph.id, url: ph.url, ocr: '', dist: 99, mismatch: false, reason: 'no plate-like OCR' };
        appendFileSync(LOG, JSON.stringify(entry) + '\n');
        continue;
      }
      // Лучший кандидат среди plate-like строк
      let bestDist = 99;
      let bestOcr = '';
      for (const p of plates) {
        const d = lev(p, goldCanon);
        if (d < bestDist) { bestDist = d; bestOcr = p; }
      }
      // Несовпадение: OCR читает plate-like строку, далёкую от номера карточки
      const isMismatch = bestDist > 3;
      const entry = { ts: new Date().toISOString(), car_id: car.id, registry_no: car.registry_no, gold: car.plate, photo_id: ph.id, url: ph.url, ocr: bestOcr, dist: bestDist, mismatch: isMismatch };
      appendFileSync(LOG, JSON.stringify(entry) + '\n');
      if (isMismatch) {
        mismatched++;
        console.log(`  MISMATCH ${car.registry_no} photo ${ph.id}: ${car.plate} vs ${bestOcr} (dist ${bestDist})`);
        if (!DRY) {
          const now = new Date().toISOString();
          run('UPDATE photos SET disputed=1, disputed_reason=?, disputed_at=? WHERE id=?',
            [`OCR: номер на фото (${bestOcr}) не совпадает с карточкой (${car.plate})`, now, ph.id]);
        }
      } else {
        ok++;
      }
    }
  }
  console.log(`\nИтог: проверено ${checked} фото, совпало ${ok}, не совпало ${mismatched}, без plate-like OCR ${noPlate}`);
}

main().catch(e => { console.error(e); process.exit(1); });
