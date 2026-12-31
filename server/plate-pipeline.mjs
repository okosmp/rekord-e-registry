#!/usr/bin/env node
// Многоступенчатый конвейер распознавания номерного знака.
//
//   Ступень 0. Отбор кадра: размер, резкость, пригодность для чтения.
//   Ступень 1. Есть ли на фото номерная табличка (детектор OpenCV,
//              scripts/plate-detect.py). Если нет — OCR не запускается.
//   Ступень 2. Страна: подсказки реестра и источника + совпадение строки OCR
//              с шаблонами номеров страны + код региона + цвет таблички.
//   Ступень 3. Версия номера страны (тип и годы): транзит, такси, мото,
//              старый/новый формат и т.д. — какие версии встречаются в данных.
//   Ступень 4. Символы: OCR только по найденной табличке, правка по модели
//              (матрица ошибок OCR) внутри выбранной версии номера.
//
// Каждая ступень возвращает решение и уверенность, чтобы вызывающий код мог
// отбросить сомнительный результат и не писать мусор в реестр.

import { spawnSync, spawn as spawnChild } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './db.mjs';
import {
  canonicalPlate, classifyPlate, countryFromName, findPlatesAny, formatPlate, regionFromPlate,
} from './plate.mjs';
import { TEMPLATE_RE, priorScore, rankTemplates, recognizeWithModel } from './plate-model.mjs';

const CROPS_ROOT = '/tmp/plate-stage-crops';

/** Ограничить ожидание OCR: зависший вызов не должен вешать весь батч. */
function withTimeout(promise, ms, fallback = null) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    timeout,
  ]).catch(() => fallback);
}
const SOURCE_COUNTRY = { kufar: 'BY', autoria: 'UA' };
const COUNTRY_NAMES = {
  RU: 'Россия', BY: 'Беларусь', UA: 'Украина', KZ: 'Казахстан',
  KG: 'Кыргызстан', UZ: 'Узбекистан', AM: 'Армения', AZ: 'Азербайджан',
  MD: 'Молдова', SU: 'СССР', CIS: 'СНГ',
};

/** Ступень 0: можно ли вообще читать кадр. */
export function frameStage(image) {
  if (!image || image.verdict === 'unreadable') {
    return { ok: false, reason: 'файл не читается или слишком мал', sharpness: 0 };
  }
  const megapixels = (image.width * image.height) / 1e6;
  if (image.sharpness < 8) {
    return { ok: false, reason: 'кадр размыт', sharpness: image.sharpness };
  }
  return { ok: true, sharpness: image.sharpness, megapixels: Number(megapixels.toFixed(2)) };
}

/**
 * Быстрое чтение всего кадра: находит слова и их рамки. Это подсказка для
 * детектора таблички — где OCR уже увидел текст, похожий на номер.
 */
export async function probeFrame(worker, file) {
  try {
    const out = await withTimeout(
      worker.recognize(file, { tessedit_pageseg_mode: '11' }, { blocks: true }),
      15000,
      null,
    );
    if (!out) return { words: [], text: '' };
    const words = [];
    for (const block of out.data.blocks || []) {
      for (const par of block.paragraphs || []) {
        for (const line of par.lines || []) {
          for (const word of line.words || []) {
            if (!word.text || !word.bbox) continue;
            words.push({
              text: word.text,
              conf: word.confidence ?? 0,
              box: [word.bbox.x0, word.bbox.y0, word.bbox.x1, word.bbox.y1],
            });
          }
        }
      }
    }
    return { words, text: out.data.text || '' };
  } catch {
    return { words: [], text: '' };
  }
}

/** Похоже ли слово на номерную строку. */
function plateishWord(text, box) {
  const canon = canonicalPlate(text);
  if (canon.length < 5 || canon.length > 9) return false;
  const [x0, y0, x1, y1] = box;
  const w = x1 - x0;
  const h = y1 - y0;
  if (h < 14 || w < 55) return false;
  const aspect = w / Math.max(h, 1);
  if (aspect < 1.6 || aspect > 7.5) return false;
  if (findPlatesAny(text).length) return true;
  return /\d/.test(canon) && /[А-ЯЁІЇЄҐA-Z]/.test(canon);
}

/** Склеивает соседние слова одной строки в одну рамку. */
export function plateHints(probe) {
  const words = (probe.words || []).filter((w) => plateishWord(w.text, w.box)).sort((a, b) => a.box[0] - b.box[0]);
  const used = new Set();
  const boxes = [];
  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    let [x0, y0, x1, y1] = words[i].box;
    let text = words[i].text;
    used.add(i);
    for (let j = i + 1; j < words.length; j++) {
      if (used.has(j)) continue;
      const b = words[j].box;
      const h = Math.max(1, Math.max(y1 - y0, b[3] - b[1]));
      const overlap = Math.min(y1, b[3]) - Math.max(y0, b[1]);
      const gap = b[0] - x1;
      if (overlap < 0.6 * h || gap < -0.4 * h || gap > 0.9 * h) continue;
      x0 = Math.min(x0, b[0]);
      y0 = Math.min(y0, b[1]);
      x1 = Math.max(x1, b[2]);
      y1 = Math.max(y1, b[3]);
      text += ` ${words[j].text}`;
      used.add(j);
    }
    boxes.push({ box: [x0, y0, x1, y1], text });
  }
  // Убираем рамки, которые почти совпадают.
  const out = [];
  for (const cand of boxes) {
    const [x0, y0, x1, y1] = cand.box;
    const dup = out.some((o) => {
      const [a0, b0, a1, b1] = o.box;
      const ix = Math.max(0, Math.min(x1, a1) - Math.max(x0, a0));
      const iy = Math.max(0, Math.min(y1, b1) - Math.max(y0, b0));
      return ix * iy > 0.6 * Math.min((x1 - x0) * (y1 - y0), (a1 - a0) * (b1 - b0));
    });
    if (!dup) out.push(cand);
  }
  return out;
}

/** Ступень 1: запускает детектор табличек на пачке фотографий. */
export function detectPlates(files, hints = {}) {
  if (!files.length) return [];
  mkdirSync(CROPS_ROOT, { recursive: true });
  const input = join(CROPS_ROOT, 'input.json');
  writeFileSync(input, JSON.stringify({ images: files, hints }));
  const outdir = join(CROPS_ROOT, `batch-${Date.now()}`);
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-detect.py'), outdir, input], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`Детектор табличек: ${(res.stderr || '').slice(0, 300)}`);
  try {
    return JSON.parse(res.stdout || '{"images":[]}').images || [];
  } catch {
    return [];
  }
}

function candidateVotes(text, cropKey, votes) {
  for (const hit of findPlatesAny(text)) {
    const key = hit.canon;
    if (!votes.has(key)) {
      votes.set(key, { canon: key, country: hit.country, crops: new Set(), hits: 0, evidence: [] });
    }
    const v = votes.get(key);
    v.hits += hit.count;
    v.crops.add(cropKey);
    if (v.evidence.length < 3) v.evidence.push(String(text).trim().slice(0, 120).replace(/\s+/g, ' '));
  }
  // Сырое чтение может путать цифру с буквой (0↔О). Модель исправит такую
  // строку по шаблону версии, если она похожа на номер по составу.
  for (const line of String(text || '').split(/\n+/)) {
    const canon = canonicalPlate(line);
    if (canon.length < 6 || canon.length > 10) continue;
    const digits = (canon.match(/\d/g) || []).length;
    const letters = (canon.match(/[А-ЯЁІЇЄҐ]/g) || []).length;
    if (digits < 3 || letters < 2) continue;
    const key = `~${canon}`;
    if (!votes.has(key)) {
      votes.set(key, { canon, country: null, crops: new Set(), hits: 0, evidence: [] });
    }
    const v = votes.get(key);
    v.hits += 1;
    v.crops.add(cropKey);
    if (v.evidence.length < 3) v.evidence.push(String(text).trim().slice(0, 120).replace(/\s+/g, ' '));
  }
}

/** Символы, которые могут быть на табличке: без служебных слов вроде RUS. */
const PLATE_CHARS = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯІЇЄҐ0123456789';

/**
 * Читает один кроп таблички в нескольких режимах.
 * Останавливается, когда набрано два удачных прочтения: этого хватает для
 * подтверждения, дальше тратить время незачем.
 */
let easyOcrChecked = null;
function easyOcrAvailable() {
  if (easyOcrChecked !== null) return easyOcrChecked;
  try {
    const res = spawnSync('python3', ['-c', 'import easyocr'], { encoding: 'utf8', timeout: 15000 });
    easyOcrChecked = res.status === 0;
  } catch {
    easyOcrChecked = false;
  }
  return easyOcrChecked;
}

/** Пакетное чтение кропов через EasyOCR: один запуск Python на все кропы. */
function easyOcrBatch(paths) {
  const unique = [...new Set(paths.filter((p) => p && existsSync(p)))];
  if (!unique.length || !easyOcrAvailable()) return {};
  try {
    const input = join(CROPS_ROOT, `easy-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(input, JSON.stringify(unique));
    const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-easyocr.py'), input], {
      encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024,
    });
    if (res.status !== 0) return {};
    return JSON.parse(res.stdout || '{}');
  } catch {
    return {};
  }
}

let paddleOcrChecked = null;
let paddleDaemon = null;
let paddleDaemonBuf = '';
let paddleDaemonQueue = [];
let paddleDaemonBroken = false;

function paddleOcrAvailable() {
  if (paddleOcrChecked !== null) return paddleOcrChecked;
  try {
    const res = spawnSync('python3', ['-c', 'import paddleocr'], { encoding: 'utf8', timeout: 20000 });
    paddleOcrChecked = res.status === 0;
  } catch {
    paddleOcrChecked = false;
  }
  return paddleOcrChecked;
}

function startPaddleDaemon() {
  if (paddleDaemonBroken) return null;
  if (paddleDaemon && !paddleDaemon.killed && paddleDaemon.stdin && !paddleDaemon.stdin.destroyed) return paddleDaemon;
  try {
    paddleDaemon = spawnChild('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), '--daemon'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, OMP_NUM_THREADS: '2', PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' },
    });
    paddleDaemonBuf = '';
    paddleDaemon.stdout.on('data', (chunk) => {
      paddleDaemonBuf += String(chunk);
      let idx;
      while ((idx = paddleDaemonBuf.indexOf('\n')) >= 0) {
        const line = paddleDaemonBuf.slice(0, idx).trim();
        paddleDaemonBuf = paddleDaemonBuf.slice(idx + 1);
        const waiter = paddleDaemonQueue.shift();
        if (!waiter) continue;
        try { waiter.resolve(JSON.parse(line || '{}')); } catch { waiter.resolve({}); }
      }
    });
    const failAll = () => {
      const q = paddleDaemonQueue.splice(0);
      for (const w of q) w.resolve({});
      paddleDaemon = null;
    };
    paddleDaemon.on('error', failAll);
    paddleDaemon.on('exit', failAll);
    return paddleDaemon;
  } catch {
    paddleDaemonBroken = true;
    return null;
  }
}

/** Пакетное чтение кропов через PaddleOCR: один процесс-демон на весь запуск. */
async function paddleOcrBatch(paths) {
  const unique = [...new Set(paths.filter((p) => p && existsSync(p)))];
  if (!unique.length || !paddleOcrAvailable()) return {};
  const proc = startPaddleDaemon();
  if (!proc || !proc.stdin || proc.stdin.destroyed) return paddleOcrBatchFallback(unique);
  return await new Promise((resolve) => {
    const timer = setTimeout(() => {
      const idx = paddleDaemonQueue.indexOf(waiter);
      if (idx >= 0) paddleDaemonQueue.splice(idx, 1);
      try { proc.kill('SIGKILL'); } catch { /* уже завершён */ }
      paddleDaemon = null;
      resolve(paddleOcrBatchFallback(unique));
    }, 45000);
    const waiter = { resolve: (v) => { clearTimeout(timer); resolve(v || {}); } };
    paddleDaemonQueue.push(waiter);
    try {
      proc.stdin.write(JSON.stringify(unique) + '\n');
    } catch {
      clearTimeout(timer);
      const idx = paddleDaemonQueue.indexOf(waiter);
      if (idx >= 0) paddleDaemonQueue.splice(idx, 1);
      resolve(paddleOcrBatchFallback(unique));
    }
  });
}

function paddleOcrBatchFallback(unique) {
  try {
    const input = join(CROPS_ROOT, `paddle-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(input, JSON.stringify(unique));
    const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), input], {
      encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024,
    });
    if (res.status !== 0) return {};
    return JSON.parse(res.stdout || '{}');
  } catch {
    return {};
  }
}

async function readCrop(worker, crop, cropKey, votes) {
  const tries = [
    [crop.crop, '6', true],
    [crop.crop_bin, '6', true],
    [crop.crop, '13', true],
    [crop.crop_bin, '13', true],
    [crop.crop, '7', false],
    [crop.crop_bin, '8', false],
    [crop.crop, '4', false],
    [crop.crop_bin, '4', false],
  ];
  if (crop.crop_deskew) tries.push([crop.crop_deskew, '6', true], [crop.crop_deskew, '7', false]);
  if (crop.crop_deskew_bin) tries.push([crop.crop_deskew_bin, '6', true], [crop.crop_deskew_bin, '8', false]);
  for (const delta of [5, 10, 15]) {
    for (const sign of [-1, 1]) {
      const path = crop[`crop_rot${sign * delta}`];
      if (path) tries.push([path, '6', true], [path, '7', false]);
    }
  }

  for (const [path, psm, whitelist] of tries) {
    if (!path || !existsSync(path)) continue;
    try {
      const options = { tessedit_pageseg_mode: psm };
      if (whitelist) options.tessedit_char_whitelist = PLATE_CHARS;
      const out = await withTimeout(worker.recognize(path, options), 6000, null);
      if (!out) continue;
      const text = out.data?.text || '';
      candidateVotes(text, cropKey, votes);
      // Не останавливаемся на первом удачном ответе: пробуем все варианты кропа/PSM,
      // чтобы собрать полный набор кандидатов (включая сырые plate-like строки).
    } catch { /* сбойный кроп пропускаем */ }
  }
}

/** Ступень 2: оценка стран по строкам OCR, подсказкам реестра и источнику. */
export function countryScores(model, candidates, ctx = {}) {
  const scores = new Map();
  const reasons = new Map();
  const add = (code, points, why) => {
    if (!code || !points) return;
    scores.set(code, (scores.get(code) || 0) + points);
    if (!reasons.has(code)) reasons.set(code, []);
    if (why && reasons.get(code).length < 4) reasons.get(code).push(why);
  };

  const hint = countryFromName(ctx.country);
  if (hint) add(hint, 2.4, 'страна машины в реестре');
  const fromSource = SOURCE_COUNTRY[ctx.source];
  if (fromSource) add(fromSource, 1.4, `источник ${ctx.source}`);

  for (const cand of candidates) {
    const canon = canonicalPlate(cand.canon);
    if (!canon) continue;
    const weight = Math.min(2, 0.5 + (cand.crops || 1) * 0.4);
    for (const tpl of TEMPLATE_RE) {
      if (Math.abs(tpl.classes.length - canon.length) > 1) continue;
      const re = tpl.re;
      const exact = re.test(canon);
      if (!exact) continue;
      const freq = (model?.templateHits?.[tpl.id] || 0);
      add(tpl.country, (2.6 + Math.min(Math.log(1 + freq), 1.2)) * weight, tpl.note);
      const region = regionFromPlate(canon, COUNTRY_NAMES[tpl.country]);
      if (region) add(tpl.country, 0.9 * weight, `код региона ${region.code}`);
    }
    const grade = classifyPlate(canon);
    if (grade) add(grade, 0.4, 'формат без привязки к версии');
    if (cand.color === 'yellow') add('RU', 0.2, 'жёлтая табличка');
    if (cand.color === 'blue') add('UA', 0.2, 'синяя табличка');
  }

  const ranked = [...scores.entries()]
    .map(([code, score]) => ({
      code,
      country: COUNTRY_NAMES[code] || code,
      score: Number(score.toFixed(2)),
      reasons: reasons.get(code) || [],
    }))
    .sort((a, b) => b.score - a.score);
  const margin = ranked.length > 1 ? ranked[0].score - ranked[1].score : (ranked[0]?.score || 0);
  const decided = ranked[0] && ranked[0].score >= 2 && margin >= 0.7 ? ranked[0] : null;
  return {
    country: decided?.code || null,
    countryName: decided?.country || null,
    confidence: decided ? (margin >= 1.6 ? 'high' : 'medium') : 'low',
    margin: Number(margin.toFixed(2)),
    ranked: ranked.slice(0, 4),
  };
}

/** Ступень 3: версия номера (тип и годы) для выбранной страны. */
export function typeStage(model, canon, { country = null, year = null } = {}) {
  const ranked = canon ? rankTemplates(model, canon, { country, year }) : [];
  const top = ranked[0] || null;
  const second = ranked[1] || null;
  const gap = top ? top.score - (second?.score ?? top.score - 1) : 0;
  return {
    template: top?.id || null,
    note: top?.note || null,
    era: top?.era || null,
    cost: top?.cost ?? null,
    confidence: top ? (top.cost <= 1.6 && gap >= 0.4 ? 'high' : 'medium') : 'low',
    alternatives: ranked.slice(1, 4).map((t) => ({ id: t.id, score: t.score, cost: t.cost })),
  };
}

/**
 * Ступени 0–4 по машине: несколько фото, накопление подтверждений.
 * Возвращает решение, версии номера и отчёт по ступеням.
 */
export async function analyzeCar(worker, files, { model, country = null, year = null, source = null, maxPhotos = 3 } = {}) {
  const stages = { frames: [], detection: [], country: null, type: null, chars: null };
  if (!files.length) {
    return { status: 'no-photos', votes: [], stages };
  }
  let detected = [];
  let probeCache = [];
  try {
    const photos = files.slice(0, maxPhotos);
    const hints = {};
    const probes = await Promise.all(photos.map((file) => probeFrame(worker, file)));
    probes.forEach((probe, i) => {
      const boxes = plateHints(probe).map((h) => h.box);
      if (boxes.length) hints[photos[i]] = boxes;
    });
    detected = detectPlates(photos, hints);
    probeCache = probes;
  } catch (err) {
    stages.error = String(err.message || err);
    return { status: 'detector-error', votes: [], stages };
  }

  const votes = new Map();
  let plateFrames = 0;
  const easyJobs = [];
  for (const [i, image] of detected.entries()) {
    const frame = frameStage(image);
    stages.frames.push({ src: image.src, ...frame });
    if (!frame.ok) {
      stages.detection.push({ src: image.src, verdict: 'bad-frame', candidates: 0 });
      continue;
    }
    if (image.verdict !== 'plate') {
      stages.detection.push({ src: image.src, verdict: 'no-plate', candidates: 0, best: image.candidates?.[0]?.score ?? 0 });
      continue;
    }
    plateFrames += 1;
    stages.detection.push({
      src: image.src,
      verdict: 'plate',
      candidates: image.candidates.length,
      best: image.candidates[0]?.score ?? 0,
      chars: image.candidates[0]?.chars ?? 0,
      color: image.candidates[0]?.color ?? null,
    });
    for (const [j, crop] of image.candidates.entries()) {
      const cropKey = `${i}:${j}`;
      await readCrop(worker, crop, cropKey, votes);
      // EasyOCR — только как подстраховка, если Tesseract не дал строки
      // правильного формата на этом кропе. Так быстрые кадры не тормозят.
      const hasValid = [...votes.values()].some((v) => v.crops.has(cropKey) && TEMPLATE_RE.some((t) => t.re.test(v.canon)));
      if (!hasValid) {
        const rotPaths = [];
        for (const delta of [5, 10, 15]) {
          for (const sign of [-1, 1]) {
            const p = crop[`crop_rot${sign * delta}`];
            if (p) rotPaths.push(p);
          }
        }
        easyJobs.push({ cropKey, paths: [crop.crop, crop.crop_bin, crop.crop_deskew, crop.crop_deskew_bin, ...rotPaths] });
      }
    }
  }
  // EasyOCR читает все кропы за один запуск и добавляет свои голоса.
  if (easyJobs.length) {
    const allPaths = easyJobs.flatMap((j) => j.paths);
    const eo = easyOcrBatch(allPaths);
    for (const job of easyJobs) {
      const texts = job.paths.map((p) => eo[p]).filter(Boolean).flat();
      if (texts.length) candidateVotes(texts.join('\n'), job.cropKey, votes);
    }
  }

  // PaddleOCR — более сильный OCR. Читает и кропы, и сами фото (уменьшенные):
  // на полном фото номер иногда читается лучше, чем на плохом кропе.
  if (easyJobs.length || !plateFrames) {
    const cropPaths = easyJobs.flatMap((j) => j.paths);
    // Добавляем исходные фото (детектор мог дать плохой кроп или не найти номер).
    const sourcePaths = files.slice(0, maxPhotos).filter(Boolean);
    const allPaths = [...new Set([...cropPaths, ...sourcePaths])];
    const po = await paddleOcrBatch(allPaths);
    for (const job of easyJobs) {
      const texts = job.paths.map((p) => po[p]).filter(Boolean).flat();
      if (texts.length) candidateVotes(texts.join('\n'), job.cropKey, votes);
    }
    // Голоса с полного фото: один "кроп" на фото, чтобы не раздувать вес.
    sourcePaths.forEach((p, idx) => {
      const texts = po[p];
      if (texts && texts.length) candidateVotes(texts.join('\n'), `full-${idx}`, votes);
    });
  }

  const candidates = [...votes.values()]
    .map((v) => ({ canon: v.canon, country: v.country, crops: v.crops.size, hits: v.hits, evidence: v.evidence }))
    .sort((a, b) => {
      // Сначала строки верного формата, затем сырые чтения с равным подтверждением.
      const fa = TEMPLATE_RE.some((t) => t.re.test(a.canon)) ? 1 : 0;
      const fb = TEMPLATE_RE.some((t) => t.re.test(b.canon)) ? 1 : 0;
      return b.crops - a.crops || fb - fa || b.hits - a.hits;
    });

  const countryStage = countryScores(model, candidates, { country, source });
  stages.country = countryStage;

  const strong = candidates.filter((c) => c.crops >= 2 || (c.hits >= 2 && c.crops >= 1));
  // Предпочитаем кандидатов, которые уже совпадают с какой-либо версией номера.
  const formatValid = candidates.filter((c) => TEMPLATE_RE.some((t) => t.re.test(c.canon)));
  const pool = formatValid.length ? formatValid : (strong.length ? strong : candidates);
  const bestCanon = (pool.slice().sort((a, b) => b.crops - a.crops || b.hits - a.hits)[0])?.canon || null;
  stages.type = typeStage(model, bestCanon, { country: countryStage.country, year });

  let modelResult = model
    ? recognizeWithModel(model, candidates, { country: countryStage.country, year })
    : null;
  // Если страна не определена, доверять строке нельзя: шаблон мог подойти случайно.
  if (modelResult && countryStage.confidence === 'low') {
    modelResult = { ...modelResult, confidence: 'low' };
  }
  if (modelResult && stages.type && stages.type.confidence === 'low') {
    modelResult = { ...modelResult, confidence: 'low' };
  }
  stages.chars = modelResult
    ? {
        plate: modelResult.plate,
        canon: modelResult.canon,
        template: modelResult.template,
        country: modelResult.country,
        correctedFrom: modelResult.correctedFrom,
        confidence: modelResult.confidence,
      }
    : null;

  let status = 'ok';
  if (!plateFrames) status = 'no-plate';
  else if (!candidates.length) status = 'plate-unreadable';
  else if (!modelResult) status = 'no-confident-plate';

  return {
    status,
    plateFrames,
    votes: candidates,
    country: countryStage.country,
    countryName: countryStage.countryName,
    type: stages.type,
    result: modelResult,
    stages,
  };
}

/** Остановить фоновый процесс PaddleOCR, чтобы батч завершался без зависания. */
export function stopOcrWorkers() {
  try { paddleDaemon?.kill('SIGKILL'); } catch { /* уже завершён */ }
  paddleDaemon = null;
}

export { formatPlate, priorScore };
