#!/usr/bin/env node
// Распознавание госномеров по фотографиям машин, у которых номер не указан.
//
//   node server/plate-batch.mjs                 # все машины без номера
//   node server/plate-batch.mjs --limit=50      # первые 50 машин
//   node server/plate-batch.mjs --dry           # только отчёт, без записи
//   node server/plate-batch.mjs --photos=4      # сколько фото на машину
//
// Логика: локальные фотографии машины увеличиваются и режутся (PIL), затем
// tesseract ищет номера РФ, Беларуси, Казахстана, Киргизии, Украины и СССР.
// Номер записывается только если он подтверждён минимум двумя прочтениями
// (два разных фото или два режима OCR на одном кропе) — OCR ошибается часто.
//
// Отчёт: data/plate-report.json, прогресс: data/plate-progress.jsonl.

import { createWorker } from 'tesseract.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all } from './db.mjs';
import { getCar, updateCar } from './store.mjs';
import { canonicalPlate, formatPlate } from './plate.mjs';
import { loadModel } from './plate-model.mjs';
import { analyzeCar, stopOcrWorkers } from './plate-pipeline.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
};

const CROPS_ROOT = '/tmp/plate-crops';
const REPORT = args.find((a) => a.startsWith('--report='))?.split('=')[1] || join(ROOT, 'data', 'plate-report.json');
const PROGRESS = args.find((a) => a.startsWith('--progress='))?.split('=')[1] || join(ROOT, 'data', 'plate-progress.jsonl');
const REAL_LOCAL = /^\/images\/(drive2|forum|kufar|autoria|oldcarfoto|platesmania)\//;

const log = (msg) => console.log(`[${new Date(Date.now() + 3*3600000).toISOString().slice(11, 19)}] ${msg}`);

function photoPath(url) {
  if (!url) return null;
  if (url.startsWith('/images/')) return join(ROOT, 'public', url);
  return null;
}

async function downloadRemote(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 2000 || buf.length > 12 * 1024 * 1024) throw new Error('размер');
  return buf;
}

async function carPhotoFiles(car, maxPhotos) {
  const photos = (car.photos || []).filter((p) => p.url);
  const real = photos.filter((p) => REAL_LOCAL.test(p.url) && existsSync(photoPath(p.url)));
  // Сначала кадры, где номер вероятнее: «сзади», «зад», «объявление».
  const rank = (p) => {
    if (p.angle === 'rear' || p.angle === 'rear34') return 0;
    const c = `${p.caption || ''}`.toLowerCase();
    if (/зад|сзади|сзаду/.test(c)) return 0;
    if (p.angle === 'front' || p.angle === 'front34') return 1;
    if (p.angle === 'side') return 2;
    if (/объявлен|listing/.test(c)) return 3;
    return 4;
  };
  real.sort((a, b) => rank(a) - rank(b));
  const files = [];
  for (const p of real.slice(0, maxPhotos)) files.push(photoPath(p.url));
  if (!files.length) {
    // Удалённые фото (opelrekord.ru) — качаем во временную папку.
    const remote = photos.filter((p) => /^https?:/.test(p.url)).slice(0, Math.min(2, maxPhotos));
    for (const [i, p] of remote.entries()) {
      try {
        const buf = await downloadRemote(p.url);
        const file = join(CROPS_ROOT, `remote-${car.id}-${i}.jpg`);
        mkdirSync(CROPS_ROOT, { recursive: true });
        writeFileSync(file, buf);
        files.push(file);
      } catch { /* фото недоступно */ }
    }
  }
  return files;
}

const workerPromise = createWorker('rus+eng', 1, {});

async function main() {
  const maxPhotos = value('photos', 4);
  const limit = value('limit', 0);
  const dry = flag('dry');
  const ocrMode = flag('ocr');
  const sourceFilter = args.find((a) => a.startsWith('--source='))?.split('=')[1] || null;
  const idsFile = args.find((a) => a.startsWith('--ids-from='))?.split('=')[1] || null;
  const carIdsFile = args.find((a) => a.startsWith('--car-ids='))?.split('=')[1] || null;
  let idSet = null;
  let carIdSet = null;
  if (idsFile) {
    idSet = new Set();
    for (const line of readFileSync(idsFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/rekord\/(\d+)/) || line.match(/^(\d+)\s*$/);
      if (m) idSet.add(m[1]);
    }
  }
  if (carIdsFile) {
    carIdSet = new Set(readFileSync(carIdsFile, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean));
  }

  let cars;
  if (ocrMode) {
    cars = all(`SELECT id FROM cars WHERE plate_source = 'ocr' ORDER BY source, year`)
      .map((r) => getCar(r.id));
    log(`Режим OCR: машин с номером от нейросети: ${cars.length}`);
  } else {
    // Сканируем и машины без номера, и машины с OCR-номером: модель могла
    // научиться лучше, поэтому старые OCR-номера тоже проверяем заново.
    cars = all(
      `SELECT id FROM cars WHERE (plate IS NULL OR trim(plate) = '' OR plate_source = 'ocr') ORDER BY source, year`,
    ).map((r) => getCar(r.id)).filter((c) => !(c.source === 'platesmania' || ['manual','human','platesmania'].includes(c.plate_source)));
    if (sourceFilter) cars = cars.filter((c) => c.source === sourceFilter);
    if (idSet) cars = cars.filter((c) => idSet.has(String(c.source_id)));
    if (carIdSet) cars = cars.filter((c) => carIdSet.has(String(c.id)));
    if (limit > 0) cars = cars.slice(0, limit);
    log(`Машин без номера или с OCR-номером: ${cars.length}`);
  }
  if (!ocrMode && limit > 0) cars = cars.slice(0, limit);
  if (ocrMode && limit > 0) cars = cars.slice(0, limit);

  const worker = await workerPromise;
  log('OCR готов');
  const model = loadModel();
  log(model ? 'Модель номеров загружена' : 'Модель не обучена — базовое распознавание');
  // Прошлый отчёт — для сравнения «было/стало» в итоговом логе.
  let prevReport = null;
  if (existsSync(REPORT)) {
    try { prevReport = JSON.parse(readFileSync(REPORT, 'utf8')); } catch { prevReport = null; }
  }

  const entries = [];
  const written = [];
  const owners = new Map();
  const ownerCar = new Map();
  for (const r of all(`SELECT id, registry_no, plate FROM cars WHERE plate IS NOT NULL AND trim(plate) <> ''`)) {
    owners.set(canonicalPlate(r.plate), r.registry_no);
    ownerCar.set(canonicalPlate(r.plate), r.id);
  }
  const used = new Set(owners.keys());
  // Ручные и platesmania номера — эталон, используются как подсказка для коррекции OCR.
  const trustedPlates = all(`SELECT DISTINCT c.plate FROM cars c WHERE c.plate IS NOT NULL AND trim(c.plate) <> '' AND (c.plate_source IN ('manual','human','platesmania') OR c.source = 'platesmania')`).map((r) => r.plate).filter(Boolean);
  function lev(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let cur = [i];
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      prev = cur;
    }
    return prev[b.length];
  }

  const stageStats = { noPlate: 0, plateUnreadable: 0, noConfident: 0, detected: 0, countryOk: 0, typeOk: 0 };

  for (const [idx, car] of cars.entries()) {
    const files = await carPhotoFiles(car, maxPhotos);
    if (!files.length) {
      entries.push({ carId: car.id, registryNo: car.registry_no, source: car.source, year: car.year, status: 'no-photos', candidates: [] });
      continue;
    }
    let res;
    try {
      res = await analyzeCar(worker, files, {
        model, country: car.country, year: car.year, source: car.source, maxPhotos,
      });
    } catch (err) {
      entries.push({ carId: car.id, registryNo: car.registry_no, source: car.source, year: car.year, status: 'pipeline-error', error: String(err.message || err), candidates: [] });
      continue;
    }

    const allCandidates = res.votes.slice(0, 8).map((v) => `${formatPlate(v.canon)} (${v.crops} фото, ${v.hits})`);
    const stages = {
      detection: res.stages.detection.map((d) => d.verdict),
      country: res.country,
      countryConfidence: res.stages.country?.confidence || 'low',
      type: res.stages.type?.template || null,
      typeConfidence: res.stages.type?.confidence || 'low',
    };
    if (res.status === 'no-plate') stageStats.noPlate += 1;
    if (res.status === 'plate-unreadable') stageStats.plateUnreadable += 1;
    if (res.status === 'no-confident-plate') stageStats.noConfident += 1;
    if (res.plateFrames > 0) stageStats.detected += 1;
    if (res.country) stageStats.countryOk += 1;
    if (res.stages.type?.template) stageStats.typeOk += 1;

    const best = res.result && res.result.canon && res.result.confidence === 'high'
      ? {
          canon: res.result.canon,
          country: res.result.country,
          display: res.result.plate,
          correctedFrom: res.result.correctedFrom,
          template: res.result.template,
        }
      : null;

    if (!best) {
      entries.push({
        carId: car.id, registryNo: car.registry_no, source: car.source, year: car.year,
        status: res.status === 'no-plate' ? 'no-plate' : 'not-recognized',
        photos: files.length, candidates: allCandidates, stages,
        note: res.status === 'no-plate' ? 'Номерной таблички на фотографиях нет' : 'Табличка есть, но номер не подтверждён',
      });
    } else if (used.has(best.canon) && ownerCar.get(best.canon) !== car.id) {
      entries.push({ carId: car.id, registryNo: car.registry_no, source: car.source, year: car.year, status: 'conflict', plate: best.display, candidates: allCandidates, stages, note: `номер уже у ${owners.get(best.canon) || 'другой машины'}` });
    } else if (!dry) {
      const note = best.correctedFrom
        ? `Номер распознан по фотографии (OCR + модель, исправлено ${formatPlate(best.correctedFrom)})`
        : 'Номер распознан по фотографии (OCR, подтверждён несколькими кадрами)';
      const upd = updateCar(car.id, { plate: best.display, plate_source: 'ocr' }, { note });
      if (upd) {
        used.add(best.canon);
        written.push({ carId: car.id, registryNo: car.registry_no, plate: best.display, source: car.source });
        entries.push({
          carId: car.id, registryNo: car.registry_no, source: car.source, year: car.year,
          status: 'written', plate: best.display, country: best.country,
          template: best.template, correctedFrom: best.correctedFrom || null,
          candidates: allCandidates, stages,
        });
        log(`${car.registry_no}: ${best.display} (${res.country || '?'}, ${best.template || '?'})`);
      }
    } else {
      entries.push({ carId: car.id, registryNo: car.registry_no, source: car.source, year: car.year, status: 'would-write', plate: best.display, candidates: allCandidates, stages });
    }

    appendFileSync(PROGRESS, `${JSON.stringify({ i: idx + 1, total: cars.length, carId: car.id, status: entries[entries.length - 1].status, plate: entries[entries.length - 1].plate || null })}\n`);
    if ((idx + 1) % 10 === 0) {
      log(`Обработано ${idx + 1}/${cars.length}, записано номеров ${written.length}`);
      writeFileSync(REPORT, JSON.stringify({
        generatedAt: new Date().toISOString(),
        partial: true,
        processed: idx + 1,
        total: cars.length,
        written: written.length,
        stages: stageStats,
        entries,
      }, null, 1));
    }
  }

  const count = (s) => entries.filter((e) => e.status === s).length;
  const report = {
    generatedAt: new Date().toISOString(),
    partial: false,
    total: cars.length,
    written: written.length,
    statuses: {
      written: count('written') + count('would-write'),
      notRecognized: count('not-recognized'),
      noPlate: count('no-plate'),
      noPhotos: count('no-photos'),
      conflict: count('conflict'),
      pipelineError: count('pipeline-error'),
    },
    stages: stageStats,
    entries,
  };
  writeFileSync(REPORT, JSON.stringify(report, null, 1));
  log(`Готово: записано ${report.written}, без номера на фото ${report.statuses.noPlate}, не распознано ${report.statuses.notRecognized}, без фото ${report.statuses.noPhotos}`);
  if (prevReport && !prevReport.partial) {
    const prevWritten = prevReport.written ?? 0;
    const prevNot = prevReport.statuses?.notRecognized ?? 0;
    const prevNoPlate = prevReport.statuses?.noPlate ?? 0;
    const diff = report.written - prevWritten;
    log(`Было: всего ${prevReport.total ?? 0}, записано ${prevWritten}, не распознано ${prevNot}, без номера на фото ${prevNoPlate}`);
    log(`Стало: всего ${report.total}, записано ${report.written}, не распознано ${report.statuses.notRecognized}, без номера на фото ${report.statuses.noPlate}; записанных номеров ${diff >= 0 ? '+' : ''}${diff}`);
  }
  log(`Ступени: табличка найдена у ${stageStats.detected}, страна у ${stageStats.countryOk}, версия у ${stageStats.typeOk}`);
  try {
    const ev = JSON.parse(readFileSync(join(ROOT, 'data', 'plate-eval.json'), 'utf8'));
    if (ev?.before && ev?.after) {
      const delta = Number((ev.after.exactPct - ev.before.exactPct).toFixed(1));
      log(`Итог переобучения номеров: проверка (${ev.dataset || 'датасет'}, ${ev.examples} машин): точных до ${ev.before.exact}/${ev.examples} (${ev.before.exactPct}%), после ${ev.after.exact}/${ev.examples} (${ev.after.exactPct}%), ${delta >= 0 ? '+' : ''}${delta} п.п.; уверенных до ${ev.before.high} (точных ${ev.before.highExact}), после ${ev.after.high} (точных ${ev.after.highExact}).`);
    }
  } catch { /* нет отчёта модели */ }
  log(`Отчёт: ${REPORT}`);
  stopOcrWorkers();
  try {
    await Promise.race([worker.terminate(), new Promise((resolve) => setTimeout(resolve, 3000))]);
  } catch { /* worker уже остановлен */ }
  // Не даём фоновым дочерним процессам OCR держать батч после записи отчёта.
  process.exit(0);
}

main().catch((err) => {
  console.error('Ошибка:', err);
  process.exit(1);
});
