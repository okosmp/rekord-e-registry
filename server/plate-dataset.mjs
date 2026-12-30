#!/usr/bin/env node
// Сбор датасета распознавания номеров по «золотым» примерам.
//
//   node server/plate-dataset.mjs --limit=200 --offset=0
//
// Берём машины с доверенным номером (platesmania, ручной ввод), у которых есть
// фотографии. На каждом кадре ищем табличку детектором OpenCV (scripts/plate-detect.py),
// который учитывает угол съёмки, затем OCR-им все кропы (включая deskew и повёрнутые
// варианты) и голосуем по нескольким кадрам одной машины.
//
// Результат: data/plate-dataset3.jsonl.

import { spawnSync } from 'node:child_process';
import { createWorker } from 'tesseract.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all } from './db.mjs';
import { canonicalPlate, findPlatesAny } from './plate.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
};

const CROPS_ROOT = '/tmp/plate-dataset-crops';
const OUT = join(ROOT, 'data', args.find((a) => a.startsWith('--file='))?.split('=')[1] || 'plate-dataset3.jsonl');
const PHOTO_RE = /^\/images\/(drive2|forum|kufar|autoria|oldcarfoto|platesmania)\//;
const MAX_PHOTOS = value('photos', 4);

const log = (msg) => console.log(`[${new Date(Date.now() + 3*3600000).toISOString().slice(11, 19)}] ${msg}`);

function photoPath(url) {
  if (!url) return null;
  if (url.startsWith('/images/')) return join(ROOT, 'public', url);
  return null;
}

function detectPlates(files, hints = {}) {
  if (!files.length) return [];
  mkdirSync(CROPS_ROOT, { recursive: true });
  const input = join(CROPS_ROOT, 'input.json');
  writeFileSync(input, JSON.stringify({ images: files, hints }));
  const outdir = join(CROPS_ROOT, `batch-${Date.now()}`);
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-detect.py'), outdir, input], {
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.status !== 0) return [];
  try {
    return JSON.parse(res.stdout || '{"images":[]}').images || [];
  } catch {
    return [];
  }
}

function cropPaths(img) {
  const out = [];
  if (!img || !img.candidates) return out;
  for (const c of img.candidates) {
    if (c.crop) out.push(c.crop);
    if (c.crop_bin) out.push(c.crop_bin);
    if (c.crop_deskew) out.push(c.crop_deskew);
    if (c.crop_deskew_bin) out.push(c.crop_deskew_bin);
    for (const k of Object.keys(c)) {
      if (k.startsWith('crop_rot')) out.push(c[k]);
    }
  }
  return out;
}

function collect(text, cropKey, map) {
  for (const hit of findPlatesAny(text)) {
    if (!map.has(hit.canon)) map.set(hit.canon, { canon: hit.canon, country: hit.country, crops: new Set(), hits: 0, texts: [] });
    const v = map.get(hit.canon);
    v.hits += hit.count;
    v.crops.add(cropKey);
    if (v.texts.length < 3) v.texts.push(text.trim().slice(0, 120).replace(/\s+/g, ' '));
  }
  // Сырые plate-like строки.
  for (const line of String(text || '').split(/\n+/)) {
    const canon = canonicalPlate(line);
    if (canon.length < 6 || canon.length > 10) continue;
    const digits = (canon.match(/\d/g) || []).length;
    const letters = (canon.match(/[А-ЯЁІЇЄҐ]/g) || []).length;
    if (digits < 3 || letters < 2) continue;
    const key = `~${canon}`;
    if (!map.has(key)) map.set(key, { canon, country: null, crops: new Set(), hits: 0, texts: [] });
    const v = map.get(key);
    v.hits += 1;
    v.crops.add(cropKey);
    if (v.texts.length < 3) v.texts.push(text.trim().slice(0, 120).replace(/\s+/g, ' '));
  }
}

const serialize = (map) => [...map.values()]
  .map((v) => ({ canon: v.canon, country: v.country, crops: v.crops.size, hits: v.hits, texts: v.texts }))
  .sort((a, b) => b.crops - a.crops || b.hits - a.hits);

async function main() {
  const limit = value('limit', 200);
  const offset = value('offset', 0);
  const done = new Set();
  if (existsSync(OUT)) {
    for (const line of readFileSync(OUT, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { done.add(JSON.parse(line).carId); } catch { /* обрыв строки */ }
    }
  }

  const rows = all(
    `SELECT c.id, c.plate, c.year, c.country, c.source FROM cars c
      WHERE (c.plate_source IN ('manual','human','platesmania') OR c.source = 'platesmania')
        AND c.plate IS NOT NULL AND trim(c.plate) <> ''`,
  );
  const meta = new Map(rows.map((r) => [r.id, r]));
  const photosByCar = new Map();
  for (const p of all(`SELECT car_id, url, caption FROM photos`)) {
    if (!photosByCar.has(p.car_id)) photosByCar.set(p.car_id, []);
    photosByCar.get(p.car_id).push(p);
  }

  const cars = rows
    .map((r) => r.id)
    .filter((id) => (photosByCar.get(id) || []).some((p) => PHOTO_RE.test(p.url) && existsSync(photoPath(p.url))));
  const sample = cars.slice(offset, offset + limit);
  log(`Машин в датасете: ${sample.length}, уже готово: ${done.size}`);

  const worker = await createWorker('rus+eng', 1, {});
  let n = 0;
  for (const id of sample) {
    if (done.has(id)) continue;
    const car = meta.get(id);
    const photos = (photosByCar.get(id) || []).filter((p) => PHOTO_RE.test(p.url) && existsSync(photoPath(p.url)));
    const rank = (p) => (/зад|сзади|сзаду|номер|plate/.test(`${p.caption || ''}`.toLowerCase()) ? 0 : 1);
    photos.sort((a, b) => rank(a) - rank(b));
    const selected = photos.slice(0, MAX_PHOTOS);
    const map = new Map();

    const detected = detectPlates(selected.map((p) => photoPath(p.url)));
    for (const [i, img] of detected.entries()) {
      if (img.verdict !== 'plate') continue;
      const paths = cropPaths(img);
      for (const [j, path] of paths.entries()) {
        for (const psm of ['6', '7', '13']) {
          try {
            const out = await worker.recognize(path, { tessedit_pageseg_mode: psm, tessedit_char_whitelist: 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯІЇЄҐ0123456789' });
            collect(out.data?.text || '', `${i}:${j}`, map);
          } catch { /* сбойный кроп */ }
        }
      }
    }
    // PaddleOCR — более сильный OCR для грязных/наклонных табличек.
    const allCropPaths = [];
    for (const img of detected) {
      if (img.verdict !== 'plate') continue;
      allCropPaths.push(...cropPaths(img));
    }
    if (allCropPaths.length) {
      try {
        const input = join(CROPS_ROOT, `paddle-${Date.now()}.json`);
        writeFileSync(input, JSON.stringify([...new Set(allCropPaths)]));
        const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), input], {
          encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024,
        });
        if (res.status === 0) {
          const po = JSON.parse(res.stdout || '{}');
          for (const [i, img] of detected.entries()) {
            if (img.verdict !== 'plate') continue;
            const paths = cropPaths(img);
            for (const [j, path] of paths.entries()) {
              const texts = po[path];
              if (texts && texts.length) collect(texts.join('\n'), `${i}:${j}`, map);
            }
          }
        }
      } catch { /* paddle недоступен */ }
    }
    // PaddleOCR по полному фото (иногда читает лучше, чем кропы).
    for (const ph of selected) {
      try {
        const input = join(CROPS_ROOT, `paddle-full-${Date.now()}.json`);
        writeFileSync(input, JSON.stringify([photoPath(ph.url)]));
        const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), input], {
          encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
        });
        if (res.status === 0) {
          const po = JSON.parse(res.stdout || '{}');
          const texts = po[photoPath(ph.url)];
          if (texts && texts.length) collect(texts.join('\n'), `full-${ph.url}`, map);
        }
      } catch { /* paddle недоступен */ }
    }
    // Если детектор не нашёл табличку, пробуем OCR на полном кадре.
    if (map.size === 0) {
      for (const [i, ph] of selected.entries()) {
        try {
          const out = await worker.recognize(photoPath(ph.url), { tessedit_pageseg_mode: '11' });
          collect(out.data?.text || '', `full-${i}`, map);
        } catch { /* сбойный кадр */ }
      }
    }

    const rec = {
      carId: id,
      gold: canonicalPlate(car.plate),
      goldDisplay: car.plate,
      country: car.country,
      year: car.year,
      source: car.source,
      split: hash(id) % 10 < 7 ? 'train' : 'test',
      candidates: serialize(map),
      candidatesOld: [],
    };
    appendFileSync(OUT, `${JSON.stringify(rec)}\n`);
    n += 1;
    if (n % 10 === 0) log(`${n}: ${car.plate} | кандидаты: ${rec.candidates[0]?.canon || '—'} (всего ${rec.candidates.length})`);
  }
  log(`Готово, строк добавлено: ${n}`);
  await worker.terminate();
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

main().catch((err) => {
  console.error('Ошибка:', err);
  process.exit(1);
});
