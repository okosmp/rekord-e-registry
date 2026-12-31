#!/usr/bin/env node
// Модель распознавания номеров, обученная на «золотых» примерах.
//
//   node server/plate-model.mjs train     # обучить и сохранить data/plate-model.json
//   node server/plate-model.mjs eval      # замерить точность до/после на отложенной выборке
//
// Что именно обучается на золотых номерах (platesmania + ручной ввод):
//   1. Таблицы допустимых символов по позициям для каждой версии номера:
//      РФ 1993+, транзит РФ, РФ 1993–1996, СССР, Украина старая (1995–2004),
//      Украина новая (2004+), Беларусь старая/новая, Казахстан новый/старый,
//      Кыргызстан, Узбекистан, Армения, Азербайджан, Молдова.
//   2. Матрица ошибок OCR: какие символы OCR путает (О↔0, В↔8, З↔3 и т.д.)
//      и как часто. Строится сравнением ответов OCR с золотым номером на
//      обучающей части датасета.
//   3. Коды регионов страны: по золотым номерам видно, какие коды реальны.
//
// Затем модель правит ответ OCR: ищет ближайшую допустимую строку номера с
// учётом матрицы ошибок, формата страны и кода региона.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all } from './db.mjs';
import { canonicalPlate, classifyPlate, countryFromName, formatPlate, regionFromPlate } from './plate.mjs';

const MODEL_PATH = join(ROOT, 'data', 'plate-model.json');
const DATASET3 = join(ROOT, 'data', 'plate-dataset3.jsonl');
const DATASET4 = join(ROOT, 'data', 'plate-dataset4.jsonl');
const DATASET = DATASET4;
const EVAL_OUT = join(ROOT, 'data', 'plate-eval.json');

const CYR = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЭЮЯІЇЄ';
const RU_LETTERS = 'АВЕКМНОРСТУХ';
const D = 'D';
const L = 'L';

// Версии номеров по странам и годам. Классы позиций: D — цифра, L — буква.
export const TEMPLATES = [
  { id: 'RU_1993', country: 'RU', era: [1993, 1996], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'РФ 1993–1996: Б 1234 ВГ' },
  { id: 'RU_1996', country: 'RU', era: [1996, 2100], classes: `${L}${D}${D}${D}${L}${L}${D}${D}`, note: 'РФ с 1996: Б 123 ВГ 77' },
  { id: 'RU_1996_3', country: 'RU', era: [1996, 2100], classes: `${L}${D}${D}${D}${L}${L}${D}${D}${D}`, note: 'РФ, трёхзначный код региона' },
  { id: 'RU_TRANSIT', country: 'RU', era: [1996, 2100], classes: `${L}${L}${D}${D}${D}${D}${D}${D}`, note: 'Транзит РФ: АБ 1234 77' },
  { id: 'RU_TAXI', country: 'RU', era: [1996, 2100], classes: `${L}${D}${D}${L}${L}${D}${D}${D}`, note: 'РФ, такси/нерезидент' },
  { id: 'RU_MOTO', country: 'RU', era: [1996, 2100], classes: `${L}${L}${D}${D}${D}${L}${D}${D}`, note: 'РФ, прицеп/мотоцикл: АБ 123 C 77' },
  { id: 'SU_1993', country: 'SU', era: [1993, 1996], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'СССР/постсоветский 1993–1996: Б 1234 ВГ' },
  { id: 'SU_1980', country: 'SU', era: [1980, 1994], classes: `${D}${D}${D}${D}${L}${L}${L}`, note: 'СССР 1980: 1234 АБВ' },
  { id: 'SU_1980_2', country: 'SU', era: [1980, 1994], classes: `${D}${D}${D}${D}${L}${L}`, note: 'СССР 1980, две буквы' },
  { id: 'SU_1959', country: 'SU', era: [1959, 1980], classes: `${L}${L}${D}${D}${D}${D}`, note: 'СССР 1959: АБ 12-34' },
  { id: 'UA_1993', country: 'UA', era: [1993, 2004], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'Украина, старый формат 1993–2004: Б 1234 ВГ' },
  { id: 'UA_OLD', country: 'UA', era: [1995, 2004], classes: `${D}${D}${D}${D}${D}${L}${L}`, note: 'Украина 1995–2004: 12 345 СК' },
  { id: 'UA_OLD_2', country: 'UA', era: [1995, 2004], classes: `${D}${D}${D}${D}${D}${L}${L}${D}`, note: 'Украина, старый с кодом' },
  { id: 'UA_OLD_9', country: 'UA', era: [1995, 2004], classes: `${D}${D}${D}${D}${D}${D}${D}${L}${L}`, note: 'Украина 1995–2004: 12 345 67АБ' },
  { id: 'UA_NEW', country: 'UA', era: [2004, 2100], classes: `${L}${L}${D}${D}${D}${D}${L}${L}`, note: 'Украина с 2004: АА 1234 ІА' },
  { id: 'UA_TRANSIT', country: 'UA', era: [2004, 2100], classes: `${D}${D}${D}${D}${L}${L}`, note: 'Транзит Украины' },
  { id: 'BY_1993', country: 'BY', era: [1993, 2000], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'Беларусь, старый формат 1993–2000: А 1234 БВ' },
  { id: 'BY_OLD', country: 'BY', era: [1995, 2000], classes: `${D}${D}${D}${D}${L}${L}`, note: 'Беларусь 1995–2000: 1234 АБ' },
  { id: 'BY_NEW', country: 'BY', era: [2000, 2100], classes: `${D}${D}${D}${D}${L}${L}${D}`, note: 'Беларусь с 2000: 1234 АБ-7' },
  { id: 'BY_SPECIAL', country: 'BY', era: [1990, 2100], classes: `${D}${L}${L}${L}${D}${D}${D}${D}`, note: 'Беларусь, ведомственный/временный: 3ІЕ Т 5264' },
  { id: 'KZ_1993', country: 'KZ', era: [1993, 2012], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'Казахстан, старый формат 1993–2012' },
  { id: 'KZ_NEW', country: 'KZ', era: [2012, 2100], classes: `${D}${D}${D}${L}${L}${L}${D}${D}`, note: 'Казахстан с 2012: 123 ABC 02' },
  { id: 'KZ_OLD', country: 'KZ', era: [1994, 2012], classes: `${L}${D}${D}${D}${L}${L}${L}`, note: 'Казахстан 1994–2012: A 123 ABC' },
  { id: 'KG_1993', country: 'KG', era: [1993, 2016], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'Кыргызстан, старый формат 1993–2016' },
  { id: 'KG_NEW', country: 'KG', era: [2016, 2100], classes: `${D}${D}${D}${D}${L}${L}${D}${D}`, note: 'Кыргызстан: 01 1234 AB' },
  { id: 'KG_OLD', country: 'KG', era: [1991, 2016], classes: `${D}${D}${D}${D}${L}${L}${L}`, note: 'Кыргызстан старый' },
  { id: 'KG_OLD_2', country: 'KG', era: [1991, 2016], classes: `${L}${D}${D}${D}${D}${L}`, note: 'Кыргызстан старый короткий: S 1354 S' },
  { id: 'UZ', country: 'UZ', era: [1996, 2100], classes: `${D}${D}${L}${D}${D}${D}${L}${L}`, note: 'Узбекистан: 01 A 123 BC' },
  { id: 'UZ_OLD', country: 'UZ', era: [1991, 2100], classes: `${D}${D}${L}${D}${D}${D}${D}`, note: 'Узбекистан, старый: 11 S 7898' },
  { id: 'UZ_1993', country: 'UZ', era: [1993, 2005], classes: `${L}${D}${D}${D}${D}${L}${L}`, note: 'Узбекистан, формат 1990-х: В 5658 СІ' },
  { id: 'AM', country: 'AM', era: [1996, 2100], classes: `${D}${D}${L}${L}${D}${D}${D}`, note: 'Армения: 01 АБ 123' },
  { id: 'AZ', country: 'AZ', era: [1996, 2100], classes: `${D}${D}${L}${L}${D}${D}${D}`, note: 'Азербайджан: 10 АБ 123' },
  { id: 'MD', country: 'MD', era: [1995, 2100], classes: `${L}${L}${D}${D}${D}${L}${L}${L}`, note: 'Молдова: AB 123 XYZ' },
  { id: 'MD_OLD', country: 'MD', era: [1990, 2100], classes: `${L}${L}${L}${D}${D}${D}`, note: 'Молдова старая: FGW 365' },
  { id: 'MD_OLD_2', country: 'MD', era: [1990, 2100], classes: `${L}${D}${D}${D}${L}${L}`, note: 'Молдова старая короткая: Т 259 ВХ' },
];

const TEMPLATE_RE = TEMPLATES.map((t) => ({
  ...t,
  re: new RegExp(`^${t.classes.replace(/D/g, '\\d').replace(/L/g, '[А-ЯЁІЇЄҐ]')}$`),
}));

function normCountry(country) {
  if (!country) return null;
  const byName = countryFromName(country);
  if (byName) return byName;
  return /^[a-z]{2}$/i.test(String(country).trim()) ? String(country).trim().toUpperCase() : null;
}

/** Шаблоны, подходящие номеру; при известной стране — сначала её собственные версии. */
function matchingTemplates(canon, country = null) {
  const matches = TEMPLATE_RE.filter((t) => t.re.test(canon));
  const hint = normCountry(country);
  if (!hint) return matches;
  const own = matches.filter((t) => t.country === hint);
  if (own.length) return own;
  if (hint === 'SU') {
    const ru = matches.filter((t) => t.country === 'RU');
    if (ru.length) return ru;
  }
  if (hint === 'RU') {
    const su = matches.filter((t) => t.country === 'SU');
    if (su.length) return su;
  }
  return matches;
}

function preferredTemplate(canon, country = null) {
  const matches = matchingTemplates(canon, country);
  if (!matches.length) return null;
  const hint = normCountry(country);
  if (hint) {
    const own = matches.find((t) => t.country === hint);
    if (own) return own;
    if (hint === 'SU') {
      const ru = matches.find((t) => t.country === 'RU');
      if (ru) return ru;
    }
  }
  return matches[0];
}

/** Версии номеров для страны: только её шаблоны (и общие CIS), иначе все. */
function templatesForCountry(country = null) {
  const hint = normCountry(country);
  if (!hint) return TEMPLATE_RE;
  const own = TEMPLATE_RE.filter((t) => t.country === hint || t.country === 'CIS');
  if (own.length) return own;
  if (hint === 'SU') return TEMPLATE_RE.filter((t) => t.country === 'SU' || t.country === 'RU');
  return TEMPLATE_RE;
}

function classesForLength(len, country = null) {
  return templatesForCountry(country).filter((t) => t.classes.length === len);
}

function classOf(ch) {
  if (/\d/.test(ch)) return D;
  if (/[А-ЯЁІЇЄҐ]/.test(ch)) return L;
  return '?';
}

/** Левенштейн с обратным проходом: возвращает пары замен (наблюдал → истина). */
function alignPairs(observed, truth) {
  const a = observed.split('');
  const b = truth.split('');
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  const pairs = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      i -= 1;
      j -= 1;
    } else if (dp[i][j] === dp[i - 1][j - 1] + 1) {
      pairs.push([a[i - 1], b[j - 1]]);
      i -= 1;
      j -= 1;
    } else if (dp[i][j] === dp[i - 1][j] + 1) {
      pairs.push([a[i - 1], '']);
      i -= 1;
    } else {
      pairs.push(['', b[j - 1]]);
      j -= 1;
    }
  }
  while (i > 0) { pairs.push([a[i - 1], '']); i -= 1; }
  while (j > 0) { pairs.push(['', b[j - 1]]); j -= 1; }
  return pairs;
}

function readDatasetFile(file) {
  if (!existsSync(file)) return [];
  const seen = new Set();
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row = null;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || seen.has(row.carId)) continue;
    seen.add(row.carId);
    rows.push(row);
  }
  return rows;
}

function loadDatasets() {
  const d4 = readDatasetFile(DATASET4).map((r) => ({ ...r, _dataset: 'dataset4' }));
  const d3 = readDatasetFile(DATASET3).map((r) => ({ ...r, _dataset: 'dataset3' }));
  // В dataset4 кандидаты собраны новым OCR-конвейером, поэтому для машин,
  // которые есть в обоих наборах, берём строку из dataset4.
  const ids = new Set(d4.map((r) => r.carId));
  const merged = [...d4, ...d3.filter((r) => !ids.has(r.carId))];
  return { d3, d4, merged };
}

function buildModel({ d3, d4, merged, previous = null }) {
  const trainRows = merged.filter((r) => r.split === 'train');
  const testRows = merged.filter((r) => r.split === 'test');

  const carSource = new Map(all('SELECT id, plate_source FROM cars').map((r) => [r.id, r.plate_source || '']));
  const goldRows = all(
    `SELECT plate, country, year, plate_source FROM cars
      WHERE plate IS NOT NULL AND trim(plate) <> ''
        AND (plate_source IN ('manual','human','platesmania') OR source = 'platesmania')`,
  );

  const gold = [];
  const seenGold = new Set();
  const goldBySource = {};
  for (const r of goldRows) {
    const canon = canonicalPlate(r.plate);
    if (!canon || seenGold.has(canon)) continue;
    seenGold.add(canon);
    const src = r.plate_source || 'unknown';
    if (src === 'manual' || src === 'human') {
      gold.push({ canon, country: r.country, year: r.year, weight: 5, source: src });
    } else {
      gold.push({ canon, country: r.country, year: r.year, weight: 1, source: src });
    }
    goldBySource[src] = (goldBySource[src] || 0) + 1;
  }
  // Золотые строки из обучающей части датасетов, даже если их нет в БД.
  for (const row of trainRows) {
    if (!row.gold) continue;
    const canon = canonicalPlate(row.gold);
    if (!canon || seenGold.has(canon)) continue;
    seenGold.add(canon);
    gold.push({ canon, country: row.country, year: row.year, weight: 1, source: 'dataset' });
    goldBySource.dataset = (goldBySource.dataset || 0) + 1;
  }

  // 1. Шаблоны, коды регионов и распределение символов — по золотым номерам.
  // Страна золотого номера учитывается при выборе версии (Украина, Беларусь,
  // Казахстан и т.д. имеют форматы, совпадающие по длине и классам).
  const templateHits = {};
  const regions = {};
  const positionChars = {};
  for (const g of gold) {
    if (g.canon.length < 5) continue;
    const matched = preferredTemplate(g.canon, g.country);
    if (!matched) continue;
    const w = g.weight || 1;
    templateHits[matched.id] = (templateHits[matched.id] || 0) + w;
    positionChars[matched.id] = positionChars[matched.id] || matched.classes.split('').map(() => ({}));
    for (let i = 0; i < g.canon.length; i++) {
      const bag = positionChars[matched.id][i];
      if (bag) bag[g.canon[i]] = (bag[g.canon[i]] || 0) + w;
    }
    const region = regionFromPlate(g.canon, g.country);
    if (region) {
      regions[matched.id] = regions[matched.id] || {};
      regions[matched.id][region.code] = (regions[matched.id][region.code] || 0) + w;
    }
  }

  // 2. Матрица ошибок OCR — по обоим датасетам (dataset4 весомее), ручные
  // золотые примеры весят сильнее.
  const confusion = {};
  const rowTotals = {};
  let pairsUsed = 0;
  const rowsByDataset = { dataset4: 0, dataset3: 0 };
  for (const row of trainRows) {
    if (!row.gold) continue;
    const goldCanon = canonicalPlate(row.gold);
    if (!goldCanon) continue;
    const src = carSource.get(row.carId) || '';
    const rowW = (row._dataset === 'dataset4' ? 2.0 : 1.0) * ((src === 'manual' || src === 'human') ? 4 : 1);
    rowsByDataset[row._dataset] = (rowsByDataset[row._dataset] || 0) + 1;
    for (const cand of row.candidates || []) {
      const obsCanon = canonicalPlate(cand.canon);
      if (!obsCanon) continue;
      if (Math.abs(obsCanon.length - goldCanon.length) > 3) continue;
      if (lev(obsCanon, goldCanon) > 4) continue;
      for (const [obs, truth] of alignPairs(obsCanon, goldCanon)) {
        if (!obs || !truth || obs === truth) continue;
        confusion[obs] = confusion[obs] || {};
        confusion[obs][truth] = (confusion[obs][truth] || 0) + rowW;
        rowTotals[obs] = (rowTotals[obs] || 0) + rowW;
        pairsUsed += 1;
      }
    }
  }

  const trustedPlates = gold.map((g) => ({ canon: g.canon, country: g.country, year: g.year }));
  return {
    trainedAt: new Date().toISOString(),
    goldExamples: gold.length,
    goldWeighted: gold.reduce((s, g) => s + (g.weight || 1), 0),
    goldBySource,
    datasetFiles: ['plate-dataset4.jsonl', 'plate-dataset3.jsonl'],
    datasetRows: merged.length,
    trainRows: trainRows.length,
    testRows: testRows.length,
    trainRowsByDataset: {
      dataset4: trainRows.filter((r) => r._dataset === 'dataset4').length,
      dataset3: trainRows.filter((r) => r._dataset === 'dataset3').length,
    },
    testRowsByDataset: {
      dataset4: testRows.filter((r) => r._dataset === 'dataset4').length,
      dataset3: testRows.filter((r) => r._dataset === 'dataset3').length,
    },
    confusionPairs: pairsUsed,
    templates: TEMPLATES.length,
    templateHits,
    regions,
    positionChars,
    confusion,
    rowTotals,
    trustedPlates,
  };
}

export function train() {
  const oldModel = loadModel();
  const datasets = loadDatasets();
  const model = buildModel({ ...datasets, previous: oldModel });
  // Оценка «до/после» на test-частях: старую модель сравниваем с новой
  // на одних и тех же машинах, исключая проверяемый золотой номер из trusted.
  const beforeModel = oldModel || model;
  const evalReport = runEvaluation(beforeModel, model, datasets);
  writeFileSync(MODEL_PATH, JSON.stringify(model, null, 1));
  writeFileSync(EVAL_OUT, JSON.stringify(evalReport, null, 1));
  model._eval = evalReport;
  return model;
}

export function loadModel() {
  if (!existsSync(MODEL_PATH)) return null;
  try {
    return JSON.parse(readFileSync(MODEL_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function lev(a, b) {
  if (a === b) return 0;
  const m = b.length;
  let prev = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[m];
}

/** Стоимость замены «увидели obs, на самом деле truth» по матрице ошибок. */
function subCost(model, obs, truth) {
  if (obs === truth) return 0;
  const row = model.confusion[obs];
  const total = model.rowTotals[obs] || 0;
  const sameClass = classOf(obs) === classOf(truth);
  if (row && row[truth]) {
    const p = row[truth] / Math.max(total, 1);
    return Math.max(0.15, Math.min(3.2, -Math.log(p) + (sameClass ? 0 : 0.8)));
  }
  return sameClass ? 1.1 : 2.6;
}

/**
 * Правит строку OCR под конкретный шаблон версии номера.
 * Возвращает { value, cost } или null.
 */
function fitTemplate(model, cand, tpl) {
  const n = cand.length;
  const m = tpl.classes.length;
  const cost = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
  const back = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  cost[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const cur = cost[i][j];
      if (!Number.isFinite(cur)) continue;
      // удалить символ OCR (мусор)
      if (i < n && cur + 1.6 < cost[i + 1][j]) {
        cost[i + 1][j] = cur + 1.6;
        back[i + 1][j] = ['del', i, j];
      }
      if (i < n && j < m) {
        const c = cand[i];
        const cls = tpl.classes[j];
        let best = null;
        if (classOf(c) === cls) {
          best = { ch: c, add: subCost(model, c, c) };
        } else {
          // подбираем самый вероятный символ нужного класса
          const options = cls === D ? '0123456789'.split('') : CYR.split('');
          for (const t of options) {
            const add = subCost(model, c, t) + 0.35;
            if (!best || add < best.add) best = { ch: t, add };
          }
        }
        if (best && cur + best.add < cost[i + 1][j + 1]) {
          cost[i + 1][j + 1] = cur + best.add;
          back[i + 1][j + 1] = ['sub', i, j, best.ch];
        }
      }
    }
  }
  if (!Number.isFinite(cost[n][m])) return null;
  const out = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const step = back[i][j];
    if (!step) return null;
    if (step[0] === 'sub') {
      out.push(step[3]);
      i = step[1];
      j = step[2];
    } else if (step[0] === 'del') {
      i = step[1];
      j = step[2];
    } else {
      return null;
    }
  }
  const value = out.reverse().join('');
  return { value, cost: cost[n][m] };
}

/** Уверенность строки: формат, код региона, частота символов в золотых номерах. */
function priorScore(model, value, tplArg = null) {
  const tpl = tplArg || preferredTemplate(value) || TEMPLATE_RE.find((t) => t.re.test(value));
  if (!tpl) return -6;
  let score = 0;
  const hits = model.templateHits?.[tpl.id] || 0;
  score += Math.log(1 + hits) * 0.35;
  const bags = model.positionChars?.[tpl.id];
  if (bags) {
    for (let i = 0; i < value.length && i < bags.length; i++) {
      const bag = bags[i];
      const total = Object.values(bag).reduce((a, b) => a + b, 0) || 0;
      if (total > 0) {
        // Центрируем относительно типичной доли символа (~1/12), чтобы
        // длинные номера не проигрывали только из-за суммы логлайков.
        const p = ((bag[value[i]] || 0) + 0.2) / (total + 2);
        score += Math.max(-2.5, Math.log(p / 0.08)) * 0.35;
      }
    }
  }
  const region = regionFromPlate(value, tpl.country);
  const regs = model.regions?.[tpl.id];
  if (region) {
    const rf = regs?.[region.code] || 0;
    score += 1.6 + (rf > 0 ? Math.min(Math.log(1 + rf) * 0.3, 0.6) : 0);
  } else if (['RU', 'BY', 'KZ', 'UA', 'KG', 'UZ'].includes(tpl.country)) {
    score -= 1.2;
  }
  score -= (tpl.era && /TRANSIT/.test(tpl.id)) ? 0.4 : 0;
  return score;
}

/**
 * Итоговое распознавание: правим каждого кандидата OCR и выбираем лучшего.
 * Модель может вернуть и «сырой» вариант, если он лучше по сумме оценок.
 */
/**
 * Выбирает номер из ответов OCR.
 * Порядок кандидатов задаёт OCR (сначала более подтверждённые). Строка, которая
 * уже соответствует версии номера, берётся как есть. Строка неверного формата
 * правится моделью, но только если правка дешёвая.
 */
export function recognizeWithModel(model, candidates, { country = null, year = null } = {}) {
  if (!model) return null;
  const want = normCountry(country);
  const trusted = new Map();
  for (const tp of Array.isArray(model.trustedPlates) ? model.trustedPlates : []) {
    if (!tp || !tp.canon) continue;
    const c = canonicalPlate(tp.canon);
    if (c) trusted.set(c, tp);
  }

  // Одинаковые строки от разных кропов/проходов OCR суммируем.
  const agg = new Map();
  for (const cand of candidates || []) {
    const canon = canonicalPlate(cand.canon || cand);
    if (!canon || canon.length < 5 || canon.length > 10) continue;
    const crops = Math.max(1, Number(cand.crops ?? 1) || 1);
    const hits = Math.max(1, Number(cand.hits ?? 1) || 1);
    const prev = agg.get(canon);
    if (prev) {
      prev.crops += crops;
      prev.hits += hits;
    } else {
      agg.set(canon, { canon, crops, hits });
    }
  }
  const rawVotes = [...agg.values()];
  if (!rawVotes.length) return null;

  // Поддержка похожих строк (расстояние ≤ 1): OCR часто читает одну табличку
  // несколькими близкими строками, это признак реального номера.
  const nearSupport = new Map();
  for (const v of rawVotes) {
    let s = v.crops + Math.min(v.hits, 6) * 0.25;
    for (const o of rawVotes) {
      if (o.canon === v.canon) continue;
      if (Math.abs(o.canon.length - v.canon.length) > 1) continue;
      if (lev(o.canon, v.canon) <= 1) s += o.crops * 0.35 + Math.min(o.hits, 6) * 0.08;
    }
    nearSupport.set(v.canon, s);
  }

  const options = [];
  const foreignOptions = [];
  const fitTemplatesAll = want ? templatesForCountry(want) : TEMPLATE_RE;
  for (const v of rawVotes) {
    const allMatches = TEMPLATE_RE.filter((t) => t.re.test(v.canon));
    const ownMatches = fitTemplatesAll.filter((t) => t.re.test(v.canon));
    if (ownMatches.length) {
      for (const tpl of ownMatches) {
        options.push({
          value: v.canon, tpl, cost: 0, correctedFrom: null,
          crops: v.crops, hits: v.hits, raw: v, foreign: false,
        });
      }
      continue;
    }
    // Строка не подходит под формат своей страны: пробуем исправить её
    // под один из шаблонов своей страны (например, KG_NEW 0490МК39 →
    // RU_1996 О490МК39 заменой одного символа).
    const fits = [];
    for (const tpl of fitTemplatesAll) {
      if (Math.abs(tpl.classes.length - v.canon.length) > 2) continue;
      const fitted = fitTemplate(model, v.canon, tpl);
      if (!fitted || fitted.value === v.canon) continue;
      if (!tpl.re.test(fitted.value)) continue;
      if (fitted.cost > 2.4) continue;
      fits.push({ value: fitted.value, tpl, cost: fitted.cost, foreign: false });
    }
    // Если своя страна известна, но правка невозможна, разрешаем чужой формат
    // с штрафом: это лучше, чем потерять старый номер соседней страны.
    if (!fits.length && allMatches.length) {
      for (const tpl of allMatches) {
        foreignOptions.push({
          value: v.canon, tpl, cost: 0.6, correctedFrom: null,
          crops: v.crops, hits: v.hits, raw: v, foreign: true,
        });
      }
      continue;
    }
    for (const f of fits) {
      options.push({
        value: f.value, tpl: f.tpl, cost: f.cost,
        correctedFrom: f.foreign ? null : v.canon,
        crops: v.crops, hits: v.hits, raw: v, foreign: f.foreign,
      });
    }
  }
  // Чужой формат — только запасной вариант, когда под свою страну ничего
  // не подошло (иначе короткий обрывок вроде «Н176ОР» перебивал бы полный номер).
  if (!options.length) options.push(...foreignOptions);
  if (!options.length) return null;

  // Одинаковый итоговый номер оставляем один раз (с самой дешёвой версией).
  const byValue = new Map();
  for (const o of options) {
    const prev = byValue.get(o.value);
    if (!prev || o.cost < prev.cost || (o.cost === prev.cost && o.crops > prev.crops)) byValue.set(o.value, o);
  }

  const scored = [];
  for (const o of byValue.values()) {
    const tpl = o.tpl;
    const hitsTpl = model.templateHits?.[tpl.id] || 0;
    const prior = priorScore(model, o.value, tpl);
    const region = regionFromPlate(o.value, want || tpl.country);
    let strong = o.crops >= 2 || (o.hits >= 2 && o.crops >= 1);
    // Подтверждение обрезанным прочтением: OCR часто теряет хвост номера
    // («С629ВХ»), а полная строка приходит одним кропом. Если полная строка
    // начинается с подтверждённого обрывка, это веский признак верного номера.
    let prefixSupport = 0;
    for (const rv of rawVotes) {
      if (rv.canon === o.value || rv.canon.length < 5) continue;
      if (o.value.startsWith(rv.canon) && rv.crops >= 2) prefixSupport = Math.max(prefixSupport, rv.crops);
    }
    if (prefixSupport >= 2) strong = true;
    const ns = nearSupport.get(o.raw.canon) || (o.crops + Math.min(o.hits, 6) * 0.25);
    let s = 0;
    s += Math.min(o.crops, 6) * 0.8 + Math.log1p(o.hits) * 0.55;
    s += Math.min(ns, 8) * 0.2;
    if (strong) s += 1.0;
    if (prefixSupport >= 2) s += 0.9 + Math.min(prefixSupport, 4) * 0.15;
    s += Math.max(-6, Math.min(4, prior)) * 0.24;
    s += Math.log(1 + hitsTpl) * 0.18;
    if (hitsTpl > 0) s += 0.15; else s -= 1.2;
    if (region) s += 0.45;
    if (want) {
      if (tpl.country === want) s += 0.45;
      else if (tpl.country === 'CIS') s += 0.05;
      else if (o.foreign) s -= 0.8;
    }
    if (year && tpl.era && year >= tpl.era[0] && year <= tpl.era[1]) s += 0.12;
    if (o.correctedFrom) s -= o.cost * 0.25;
    else if (o.foreign) s -= o.cost * 0.25;

    let trustedHit = false;
    const tp = trusted.get(o.value);
    if (tp) {
      const tpCountry = normCountry(tp.country);
      if (!want || !tpCountry || tpCountry === want || tpCountry === 'SU' || tpCountry === 'CIS') {
        s += 1.2;
        trustedHit = true;
      }
    }
    scored.push({ ...o, strong, prefixSupport, score: s, trustedHit, margin: 0 });
  }

  // Неполная строка не должна побеждать более полный вариант той же таблички.
  for (const o of scored) {
    for (const other of scored) {
      if (other === o) continue;
      if (other.value.length > o.value.length && other.value.startsWith(o.value)
        && other.crops >= o.crops && other.hits >= o.hits) {
        o.score -= 0.8;
        break;
      }
    }
  }

  scored.sort((a, b) => b.score - a.score || b.crops - a.crops || b.hits - a.hits);
  const best = scored[0];
  const second = scored.find((o) => o.value !== best.value);
  best.margin = best.score - (second ? second.score : -1.5);
  // Слабую догадку (чужой формат без подтверждения или почти нулевой счёт)
  // вообще не выдаём как ответ.
  if (best.score < 2.2) return null;
  if (best.foreign && !best.strong) return null;
  // Уверенно только подтверждённое прочтение с заметным отрывом от второго.
  const high = best.strong && !best.foreign && best.margin >= 0.35
    && (best.trustedHit || best.prefixSupport >= 2 || best.score >= 5.0);
  return {
    plate: formatPlate(best.value),
    canon: best.value,
    country: classifyPlate(best.value) || want || null,
    template: best.tpl.id,
    correctedFrom: best.correctedFrom || null,
    confidence: high ? 'high' : 'medium',
    score: Number(best.score.toFixed(3)),
    margin: Number(best.margin.toFixed(3)),
    variants: scored.slice(1, 4).map((o) => ({
      canon: o.value,
      plate: formatPlate(o.value),
      score: Number(o.score.toFixed(2)),
      template: o.tpl.id,
    })),
  };
}

/**
 * Старый алгоритм распознавания (до переработки) — нужен только как база
 * «до» в отчёте об улучшении. Не используется в рабочем конвейере.
 */
function recognizeWithModelLegacy(model, candidates, { country = null, year = null } = {}) {
  if (!model) return null;
  const tries = [true, false];
  const support = new Map();
  for (const cand of candidates || []) {
    const c = canonicalPlate(cand.canon || cand);
    if (!c) continue;
    support.set(c, (support.get(c) || 0) + (cand.crops || 1));
  }
  let bestResult = null;
  let bestScore = -Infinity;
  for (const strongPass of tries) {
    for (const cand of candidates || []) {
      const canon = canonicalPlate(cand.canon || cand);
      if (!canon || canon.length < 5 || canon.length > 10) continue;
      const crops = cand.crops || 1;
      const hits = cand.hits || 1;
      const strong = crops >= 2 || (hits >= 2 && crops >= 1);
      if (strong !== strongPass) continue;
      const rawTpl = TEMPLATE_RE.find((t) => t.re.test(canon));
      if (rawTpl) {
        const wantCountry = country ? classifyPlate(canon, country) : null;
        if (country && rawTpl.country !== 'CIS' && wantCountry && rawTpl.country !== wantCountry) continue;
        const s = 0.8 + (strong ? 2.0 : 0) + Math.min((support.get(canon) || 1) * 0.6, 1.8) + Math.min(hits * 0.25, 1.0) + canon.length * 0.001;
        if (s > bestScore) {
          bestScore = s;
          bestResult = {
            plate: formatPlate(canon), canon, country: classifyPlate(canon), template: rawTpl.id,
            correctedFrom: cand._prior ? (cand._original || null) : null,
            confidence: strong ? 'high' : 'medium', score: Number(s.toFixed(3)), variants: [],
          };
        }
        continue;
      }
      let best = null;
      for (const tpl of classesForLength(canon.length)) {
        if (country) {
          const want = classifyPlate(canon, country);
          if (want && tpl.country !== want) continue;
        }
        const fitted = fitTemplate(model, canon, tpl);
        if (!fitted || fitted.value === canon) continue;
        if (!TEMPLATE_RE.some((t) => t.re.test(fitted.value))) continue;
        if (fitted.cost > 2.2) continue;
        const known = (model.templateHits?.[tpl.id] || 0) > 0;
        const score = -fitted.cost + priorScore(model, fitted.value) * 0.45 + (known ? 0 : -1.5) + (strong ? 1.0 : 0);
        if (!best || score > best.score) best = { ...fitted, template: tpl.id, score };
      }
      if (best) {
        const s = best.score + Math.min((support.get(canon) || 1) * 0.2, 0.8);
        if (s > bestScore) {
          bestScore = s;
          bestResult = {
            plate: formatPlate(best.value), canon: best.value, country: classifyPlate(best.value), template: best.template,
            correctedFrom: canon, confidence: strong ? 'high' : 'medium', score: Number(s.toFixed(3)), variants: [],
          };
        }
      }
    }
    if (strongPass && bestResult && bestResult.confidence === 'high') return bestResult;
  }
  return bestResult;
}

const pct = (a, b) => (b ? Number(((a / b) * 100).toFixed(1)) : 0);

function withoutTrusted(model, canon) {
  return { ...model, trustedPlates: (model.trustedPlates || []).filter((tp) => tp.canon !== canon) };
}

function metricsFor(model, rows, recognizer = recognizeWithModel) {
  let n = 0;
  let answered = 0;
  let exact = 0;
  let within1 = 0;
  let high = 0;
  let highExact = 0;
  let farWrong = 0;
  const byCountry = {};
  const byTemplate = {};
  for (const row of rows) {
    if (!row.gold) continue;
    const gold = canonicalPlate(row.gold);
    if (!gold) continue;
    n += 1;
    const res = recognizer(withoutTrusted(model, gold), row.candidates || [], {
      country: row.country,
      year: row.year,
    });
    const d = res ? lev(res.canon, gold) : 99;
    if (res) {
      answered += 1;
      if (d === 0) exact += 1;
      if (d <= 1) within1 += 1;
      if (res.confidence === 'high') {
        high += 1;
        if (d === 0) highExact += 1;
      }
    }
    if (d >= 2) farWrong += 1;
    const countryKey = normCountry(row.country) || classifyPlate(gold, row.country) || '?';
    const templateKey = preferredTemplate(gold, row.country)?.id || '?';
    for (const [bucket, key] of [[byCountry, countryKey], [byTemplate, templateKey]]) {
      bucket[key] = bucket[key] || { n: 0, answered: 0, exact: 0, high: 0, highExact: 0 };
      bucket[key].n += 1;
      if (res) {
        bucket[key].answered += 1;
        if (d === 0) bucket[key].exact += 1;
        if (res.confidence === 'high') {
          bucket[key].high += 1;
          if (d === 0) bucket[key].highExact += 1;
        }
      }
    }
  }
  return {
    n,
    answered,
    exact,
    exactPct: pct(exact, n),
    precision: pct(exact, answered),
    within1,
    within1Pct: pct(within1, n),
    high,
    highExact,
    highPct: pct(high, n),
    highPrecision: pct(highExact, high),
    farWrong,
    byCountry,
    byTemplate,
  };
}

function publicMetrics(m) {
  return {
    n: m.n,
    answered: m.answered,
    exact: m.exact,
    exactPct: m.exactPct,
    precision: m.precision,
    within1: m.within1,
    within1Pct: m.within1Pct,
    high: m.high,
    highExact: m.highExact,
    highPct: m.highPct,
    highPrecision: m.highPrecision,
    farWrong: m.farWrong,
  };
}

function mergeBuckets(beforeBucket, afterBucket) {
  const out = {};
  for (const key of new Set([...Object.keys(beforeBucket || {}), ...Object.keys(afterBucket || {})])) {
    const b = beforeBucket?.[key] || { n: 0, answered: 0, exact: 0, high: 0, highExact: 0 };
    const a = afterBucket?.[key] || { n: 0, answered: 0, exact: 0, high: 0, highExact: 0 };
    out[key] = {
      n: a.n || b.n,
      before: pct(b.exact, b.n),
      after: pct(a.exact, a.n),
      beforeExactPct: pct(b.exact, b.n),
      afterExactPct: pct(a.exact, a.n),
      beforeAnswered: pct(b.exact, b.answered),
      afterAnswered: pct(a.exact, a.answered),
      beforeExact: b.exact,
      afterExact: a.exact,
      beforeHigh: b.high,
      afterHigh: a.high,
      beforeHighExact: b.highExact,
      afterHighExact: a.highExact,
    };
  }
  return out;
}

function runEvaluation(beforeModel, afterModel, { d3, d4 }) {
  const rows4 = d4.filter((r) => r.split === 'test');
  const rows3 = d3.filter((r) => r.split === 'test');
  const b4 = metricsFor(beforeModel, rows4, recognizeWithModelLegacy);
  const a4 = metricsFor(afterModel, rows4);
  const b3 = metricsFor(beforeModel, rows3, recognizeWithModelLegacy);
  const a3 = metricsFor(afterModel, rows3);
  const cases = [];
  for (const row of rows4) {
    if (!row.gold) continue;
    const gold = canonicalPlate(row.gold);
    if (!gold) continue;
    const resB = recognizeWithModelLegacy(withoutTrusted(beforeModel, gold), row.candidates || [], { country: row.country, year: row.year });
    const resA = recognizeWithModel(withoutTrusted(afterModel, gold), row.candidates || [], { country: row.country, year: row.year });
    const dB = resB ? lev(resB.canon, gold) : 99;
    const dA = resA ? lev(resA.canon, gold) : 99;
    if ((resB?.canon || '') === (resA?.canon || '') && dB === dA) continue;
    if (cases.length >= 30) continue;
    cases.push({
      gold: formatPlate(gold),
      country: row.country,
      before: resB ? resB.plate : '—',
      after: resA ? resA.plate : '—',
      beforeDist: dB,
      afterDist: dA,
      beforeConfidence: resB?.confidence || null,
      afterConfidence: resA?.confidence || null,
      afterTemplate: resA?.template || null,
    });
  }
  const exactCandidates = rows4.filter((row) => row.gold && (row.candidates || []).some((c) => canonicalPlate(c.canon) === canonicalPlate(row.gold))).length;
  return {
    generatedAt: new Date().toISOString(),
    modelTrainedAt: afterModel.trainedAt,
    dataset: 'plate-dataset4.jsonl (test)',
    examples: rows4.length,
    before: publicMetrics(b4),
    after: publicMetrics(a4),
    byCountry: mergeBuckets(b4.byCountry, a4.byCountry),
    byTemplate: mergeBuckets(b4.byTemplate, a4.byTemplate),
    byDataset: {
      dataset4: { examples: rows4.length, before: publicMetrics(b4), after: publicMetrics(a4) },
      dataset3: { examples: rows3.length, before: publicMetrics(b3), after: publicMetrics(a3) },
    },
    candidateRecall: {
      before: null,
      beforePct: null,
      after: exactCandidates,
      afterPct: pct(exactCandidates, rows4.length),
    },
    cases,
  };
}

function printEvalSummary(report) {
  const b = report.before;
  const a = report.after;
  const delta = Number((a.exactPct - b.exactPct).toFixed(1));
  console.log(`Итог переобучения номеров: проверка (${report.dataset}, ${report.examples} машин)`);
  console.log(`  Точных номеров: до ${b.exact}/${report.examples} (${b.exactPct}%), после ${a.exact}/${report.examples} (${a.exactPct}%), ${delta >= 0 ? '+' : ''}${delta} п.п.`);
  console.log(`  Ответов модели: до ${b.answered}, после ${a.answered}; точно среди ответов ${b.precision}% → ${a.precision}%`);
  console.log(`  Уверенных (high): до ${b.high} (точных ${b.highExact}), после ${a.high} (точных ${a.highExact}); ±1 символ ${b.within1Pct}% → ${a.within1Pct}%`);
  const d3 = report.byDataset?.dataset3;
  if (d3) console.log(`  Доп. проверка (dataset3 test, ${d3.examples}): точных ${d3.before.exactPct}% → ${d3.after.exactPct}%`);
  const byCountry = Object.entries(report.byCountry || {}).map(([k, v]) => `${k}: ${v.beforeExactPct}% → ${v.afterExactPct}% (n=${v.n})`);
  if (byCountry.length) console.log(`  По странам: ${byCountry.join('; ')}`);
  const byTemplate = Object.entries(report.byTemplate || {}).map(([k, v]) => `${k}: ${v.beforeExactPct}% → ${v.afterExactPct}% (n=${v.n})`);
  if (byTemplate.length) console.log(`  По форматам: ${byTemplate.join('; ')}`);
}

function evaluate() {
  const model = loadModel();
  if (!model) {
    console.log('Нет обученной модели. Запустите: node server/plate-model.mjs train');
    return null;
  }
  const datasets = loadDatasets();
  const report = runEvaluation(model, model, datasets);
  writeFileSync(EVAL_OUT, JSON.stringify(report, null, 1));
  printEvalSummary(report);
  return report;
}

const isEntryPoint = process.argv[1] && process.argv[1].endsWith('plate-model.mjs');
const cmd = isEntryPoint ? (process.argv[2] || 'train') : 'none';
if (cmd === 'train') {
  const model = train();
  console.log(`Обучено: золотых номеров ${model.goldExamples} (вес ${model.goldWeighted}), ручных ${(model.goldBySource?.manual || 0) + (model.goldBySource?.human || 0)}, датасет ${model.datasetRows} (обучение ${model.trainRows}: dataset4=${model.trainRowsByDataset.dataset4}, dataset3=${model.trainRowsByDataset.dataset3}; проверка ${model.testRows}), пар ошибок OCR ${model.confusionPairs}`);
  console.log(`Шаблоны с данными (${Object.keys(model.templateHits).length} из ${model.templates}): ${Object.entries(model.templateHits).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${Math.round(v)}`).join(', ')}`);
  console.log(`Золотые по источникам: ${Object.entries(model.goldBySource).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  if (model._eval) printEvalSummary(model._eval);
  console.log(`Модель: ${MODEL_PATH}`);
} else if (cmd === 'eval') {
  evaluate();
} else if (isEntryPoint) {
  console.log('Использование: node server/plate-model.mjs [train|eval]');
}

/**
 * Ступень 3: ранжирует версии номера (тип/год выпуска) для строки OCR.
 * Год машины — только слабая подсказка: табличку могли повесить намного позже.
 */
export function rankTemplates(model, canon, { country = null, year = null } = {}) {
  if (!model || !canon) return [];
  const out = [];
  for (const tpl of templatesForCountry(country)) {
    if (Math.abs(tpl.classes.length - canon.length) > 2) continue;
    const fitted = fitTemplate(model, canon, tpl);
    if (!fitted) continue;
    let score = -fitted.cost + priorScore(model, fitted.value, tpl) * 0.45;
    if (!(model.templateHits?.[tpl.id] || 0)) score -= 1.5;
    if (year && tpl.era) {
      if (year >= tpl.era[0] && year <= tpl.era[1]) score += 0.4;
    }
    out.push({
      id: tpl.id,
      country: tpl.country,
      note: tpl.note,
      era: tpl.era,
      value: fitted.value,
      cost: Number(fitted.cost.toFixed(2)),
      score: Number(score.toFixed(2)),
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

export { evaluate, priorScore, lev, TEMPLATE_RE, fitTemplate, classOf };
