#!/usr/bin/env node
// Замер многоступенчатого распознавания на машинах с «золотым» номером.
//
//   node server/plate-eval-stages.mjs --limit=40 --photos=2
//
// «До» — прежний конвейер: кропы band/bumper/low, OCR psm 11/7/6, номер
// принимается при подтверждении двумя кропами.
// «После» — ступени: кадр → табличка → страна → версия → символы.
//
// Отчёт: data/plate-stages-eval.json

import { spawnSync } from 'node:child_process';
import { createWorker } from 'tesseract.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all } from './db.mjs';
import { getCar } from './store.mjs';
import { canonicalPlate, classifyPlate, findPlatesAny } from './plate.mjs';
import { loadModel, TEMPLATE_RE } from './plate-model.mjs';
import { analyzeCar } from './plate-pipeline.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
};
const LIMIT = value('limit', 40);
const MAX_PHOTOS = value('photos', 2);
const OUT = join(ROOT, 'data', 'plate-stages-eval.json');
const CROPS = '/tmp/plate-stage-eval';
const REAL_LOCAL = /^\/images\/(drive2|forum|kufar|autoria|oldcarfoto|platesmania)\//;

const lev = (a, b) => {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
};

function photoFiles(car) {
  const photos = (car.photos || []).filter((p) => REAL_LOCAL.test(p.url) && existsSync(join(ROOT, 'public', p.url)));
  const rank = (p) => (/зад|сзади/.test(`${p.caption || ''}`.toLowerCase()) ? 0 : /объявлен|listing/.test(`${p.caption || ''}`.toLowerCase()) ? 1 : 2);
  return photos.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_PHOTOS).map((p) => join(ROOT, 'public', p.url));
}

function legacyCrops(carId, files) {
  mkdirSync(CROPS, { recursive: true });
  const dir = join(CROPS, `${carId}-legacy`);
  const input = join(CROPS, `${carId}-legacy.json`);
  writeFileSync(input, JSON.stringify(files));
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-crops.py'), dir, input], { encoding: 'utf8', timeout: 90000 });
  if (res.status !== 0) return [];
  try {
    const KEEP = new Set(['band', 'band_sharp', 'band_bin', 'bumper', 'bumper_bin', 'bumper_sharp', 'low']);
    return JSON.parse(res.stdout || '[]').filter((c) => KEEP.has(c.kind));
  } catch {
    return [];
  }
}

function addVotes(text, key, votes) {
  for (const hit of findPlatesAny(text)) {
    if (!votes.has(hit.canon)) votes.set(hit.canon, { canon: hit.canon, crops: new Set(), hits: 0 });
    const v = votes.get(hit.canon);
    v.hits += hit.count;
    v.crops.add(key);
  }
}

async function legacyRead(worker, carId, files) {
  const votes = new Map();
  for (const crop of legacyCrops(carId, files)) {
    for (const psm of ['11', '7']) {
      try {
        const out = await worker.recognize(crop.crop, { tessedit_pageseg_mode: psm });
        const text = out.data?.text || '';
        addVotes(text, crop.crop, votes);
        if (findPlatesAny(text).length) break;
      } catch { /* пропускаем */ }
    }
  }
  const strong = [...votes.values()].filter((v) => v.crops.size >= 2 || (v.hits >= 2 && v.crops.size >= 1));
  strong.sort((a, b) => b.crops.size - a.crops.size || b.hits - a.hits);
  return strong[0]?.canon || null;
}

async function main() {
  const goldRows = all(
    `SELECT c.id, c.registry_no, c.plate, c.country, c.year, c.source FROM cars c
      WHERE c.plate IS NOT NULL AND trim(c.plate) <> ''
        AND (c.plate_source IN ('manual','human','platesmania') OR c.source = 'platesmania')
      ORDER BY (length(c.registry_no) * 7 + c.year * 31 + length(c.id)) , c.registry_no`,
  );
  const model = loadModel();
  const worker = await createWorker('rus+eng', 1, {});
  const rows = [];
  for (const row of goldRows) {
    if (rows.length >= LIMIT) break;
    const car = getCar(row.id);
    const files = photoFiles(car);
    if (!files.length) continue;
    const gold = canonicalPlate(row.plate);
    if (!gold) continue;
    const goldCountry = classifyPlate(gold, row.country);
    const goldTpl = TEMPLATE_RE.find((t) => t.re.test(gold))?.id || null;

    const legacy = await legacyRead(worker, car.id, files);
    const before = legacy ? lev(legacy, gold) : 99;

    const res = await analyzeCar(worker, files, { model, country: row.country, year: row.year, source: row.source, maxPhotos: MAX_PHOTOS });
    const after = res.result ? lev(res.result.canon, gold) : 99;
    const afterHigh = res.result && res.result.confidence === 'high' ? lev(res.result.canon, gold) : 99;

    rows.push({
      registryNo: row.registry_no,
      gold: row.plate,
      country: row.country,
      year: row.year,
      goldCountry,
      goldTemplate: goldTpl,
      photos: files.length,
      legacy: { plate: legacy, dist: before },
      pipeline: {
        status: res.status,
        plate: res.result?.plate || null,
        dist: after,
        high: Boolean(res.result && res.result.confidence === 'high'),
        highDist: afterHigh,
        detectedCountry: res.country,
        countryOk: Boolean(res.country && goldCountry && res.country === goldCountry),
        template: res.stages.type?.template || null,
        templateOk: Boolean(res.stages.type?.template && goldTpl && res.stages.type.template === goldTpl),
        typeConfidence: res.stages.type?.confidence || null,
        noPlateFrames: res.stages.detection.filter((d) => d.verdict === 'no-plate').length,
        plateFrames: res.stages.detection.filter((d) => d.verdict === 'plate').length,
      },
    });
    console.log(`${row.registry_no} ${row.plate} → было ${before === 99 ? '—' : legacy}, стало ${after === 99 ? '—' : res.result?.plate} (${res.status}, ${res.country || 'страна?'})`);
  }
  await worker.terminate();

  const n = rows.length;
  const pct = (a, b = n) => (b ? Number(((a / b) * 100).toFixed(1)) : 0);
  const sum = (list, fn) => list.reduce((acc, r) => acc + fn(r), 0);
  const beforeAnswered = rows.filter((r) => r.legacy.dist < 99).length;
  const afterAnswered = rows.filter((r) => r.pipeline.dist < 99).length;
  const report = {
    generatedAt: new Date().toISOString(),
    examples: n,
    stages: {
      plateDetected: sum(rows, (r) => (r.pipeline.plateFrames > 0 ? 1 : 0)),
      plateDetectedPct: pct(sum(rows, (r) => (r.pipeline.plateFrames > 0 ? 1 : 0))),
      noPlateOnly: sum(rows, (r) => (r.pipeline.plateFrames === 0 ? 1 : 0)),
      countryOk: sum(rows, (r) => (r.pipeline.countryOk ? 1 : 0)),
      countryOkPct: pct(sum(rows, (r) => (r.pipeline.countryOk ? 1 : 0))),
      templateOk: sum(rows, (r) => (r.pipeline.templateOk ? 1 : 0)),
      templateOkPct: pct(sum(rows, (r) => (r.pipeline.templateOk ? 1 : 0))),
    },
    before: {
      answered: beforeAnswered,
      exact: rows.filter((r) => r.legacy.dist === 0).length,
      within1: rows.filter((r) => r.legacy.dist <= 1 && r.legacy.dist < 99).length,
      exactPct: pct(rows.filter((r) => r.legacy.dist === 0).length),
      precisionPct: pct(rows.filter((r) => r.legacy.dist === 0).length, beforeAnswered),
    },
    after: {
      answered: afterAnswered,
      exact: rows.filter((r) => r.pipeline.dist === 0).length,
      within1: rows.filter((r) => r.pipeline.dist <= 1 && r.pipeline.dist < 99).length,
      exactPct: pct(rows.filter((r) => r.pipeline.dist === 0).length),
      precisionPct: pct(rows.filter((r) => r.pipeline.dist === 0).length, afterAnswered),
      highConfidence: rows.filter((r) => r.pipeline.high).length,
      highExact: rows.filter((r) => r.pipeline.high && r.pipeline.dist === 0).length,
    },
    rows,
  };
  writeFileSync(OUT, JSON.stringify(report, null, 1));
  console.log('');
  console.log(`Машин: ${n}`);
  console.log(`Табличка найдена: ${report.stages.plateDetected} (${report.stages.plateDetectedPct}%)`);
  console.log(`Страна верно: ${report.stages.countryOk} (${report.stages.countryOkPct}%)`);
  console.log(`Версия номера верно: ${report.stages.templateOk} (${report.stages.templateOkPct}%)`);
  console.log(`До: ответов ${beforeAnswered}, точных ${report.before.exact} (${report.before.exactPct}% всех, ${report.before.precisionPct}% ответов), ±1 ${report.before.within1}`);
  console.log(`После: ответов ${afterAnswered}, точных ${report.after.exact} (${report.after.exactPct}% всех, ${report.after.precisionPct}% ответов), ±1 ${report.after.within1}, уверенных ${report.after.highConfidence} (точных ${report.after.highExact})`);
  console.log(`Отчёт: ${OUT}`);
}

main().catch((err) => {
  console.error('Ошибка:', err);
  process.exit(1);
});
