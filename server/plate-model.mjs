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
import { canonicalPlate, classifyPlate, formatPlate, regionFromPlate } from './plate.mjs';

const MODEL_PATH = join(ROOT, 'data', 'plate-model.json');
const DATASET3 = join(ROOT, 'data', 'plate-dataset3.jsonl');
const DATASET = DATASET3;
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
  { id: 'SU_1980', country: 'SU', era: [1980, 1994], classes: `${D}${D}${D}${D}${L}${L}${L}`, note: 'СССР 1980: 1234 АБВ' },
  { id: 'SU_1980_2', country: 'SU', era: [1980, 1994], classes: `${D}${D}${D}${D}${L}${L}`, note: 'СССР 1980, две буквы' },
  { id: 'SU_1959', country: 'SU', era: [1959, 1980], classes: `${L}${L}${D}${D}${D}${D}`, note: 'СССР 1959: АБ 12-34' },
  { id: 'UA_OLD', country: 'UA', era: [1995, 2004], classes: `${D}${D}${D}${D}${D}${L}${L}`, note: 'Украина 1995–2004: 12 345 СК' },
  { id: 'UA_OLD_2', country: 'UA', era: [1995, 2004], classes: `${D}${D}${D}${D}${D}${L}${L}${D}`, note: 'Украина, старый с кодом' },
  { id: 'UA_NEW', country: 'UA', era: [2004, 2100], classes: `${L}${L}${D}${D}${D}${D}${L}${L}`, note: 'Украина с 2004: АА 1234 ІА' },
  { id: 'UA_TRANSIT', country: 'UA', era: [2004, 2100], classes: `${D}${D}${D}${D}${L}${L}`, note: 'Транзит Украины' },
  { id: 'BY_OLD', country: 'BY', era: [1995, 2000], classes: `${D}${D}${D}${D}${L}${L}`, note: 'Беларусь 1995–2000: 1234 АБ' },
  { id: 'BY_NEW', country: 'BY', era: [2000, 2100], classes: `${D}${D}${D}${D}${L}${L}${D}`, note: 'Беларусь с 2000: 1234 АБ-7' },
  { id: 'KZ_NEW', country: 'KZ', era: [2012, 2100], classes: `${D}${D}${D}${L}${L}${L}${D}${D}`, note: 'Казахстан с 2012: 123 ABC 02' },
  { id: 'KZ_OLD', country: 'KZ', era: [1994, 2012], classes: `${L}${D}${D}${D}${L}${L}${L}`, note: 'Казахстан 1994–2012: A 123 ABC' },
  { id: 'KG_NEW', country: 'KG', era: [2016, 2100], classes: `${D}${D}${D}${D}${L}${L}${D}${D}`, note: 'Кыргызстан: 01 1234 AB' },
  { id: 'KG_OLD', country: 'KG', era: [1991, 2016], classes: `${D}${D}${D}${D}${L}${L}${L}`, note: 'Кыргызстан старый' },
  { id: 'UZ', country: 'UZ', era: [1996, 2100], classes: `${D}${D}${L}${D}${D}${D}${L}${L}`, note: 'Узбекистан: 01 A 123 BC' },
  { id: 'AM', country: 'AM', era: [1996, 2100], classes: `${D}${D}${L}${L}${D}${D}${D}`, note: 'Армения: 01 АБ 123' },
  { id: 'AZ', country: 'AZ', era: [1996, 2100], classes: `${D}${D}${L}${L}${D}${D}${D}`, note: 'Азербайджан: 10 АБ 123' },
  { id: 'MD', country: 'MD', era: [1995, 2100], classes: `${L}${L}${D}${D}${D}${L}${L}${L}`, note: 'Молдова: AB 123 XYZ' },
];

const TEMPLATE_RE = TEMPLATES.map((t) => ({
  ...t,
  re: new RegExp(`^${t.classes.replace(/D/g, '\\d').replace(/L/g, '[А-ЯЁІЇЄҐ]')}$`),
}));

function classesForLength(len) {
  return TEMPLATE_RE.filter((t) => t.classes.length === len);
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

function readDataset(file = DATASET) {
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

export function train() {
  const dataset = readDataset(DATASET3);
  const trainRows = dataset.filter((r) => r.split === 'train');
  const testRows = dataset.filter((r) => r.split === 'test');

  const gold = all(
    `SELECT plate, country, year FROM cars
      WHERE plate IS NOT NULL AND trim(plate) <> ''
        AND (plate_source IN ('manual','human','platesmania') OR source = 'platesmania')`,
  ).map((r) => ({ canon: canonicalPlate(r.plate), country: r.country, year: r.year }));

  // 1. Коды регионов и частота шаблонов — по золотым номерам.
  const templateHits = {};
  const regions = {};
  const positionChars = {};
  for (const g of gold) {
    if (g.canon.length < 5) continue;
    let matched = TEMPLATE_RE.find((t) => t.re.test(g.canon));
    if (!matched) continue;
    templateHits[matched.id] = (templateHits[matched.id] || 0) + 1;
    const key = matched.id;
    positionChars[key] = positionChars[key] || matched.classes.split('').map(() => ({}));
    for (let i = 0; i < g.canon.length; i++) {
      const bag = positionChars[key][i];
      if (bag) bag[g.canon[i]] = (bag[g.canon[i]] || 0) + 1;
    }
    const region = regionFromPlate(g.canon, g.country);
    if (region) {
      regions[matched.id] = regions[matched.id] || {};
      regions[matched.id][region.code] = (regions[matched.id][region.code] || 0) + 1;
    }
  }

  // 2. Матрица ошибок OCR — по обучающей части датасета.
  const confusion = {};
  const rowTotals = {};
  let pairsUsed = 0;
  for (const row of trainRows) {
    if (!row.gold) continue;
    for (const cand of row.candidates || []) {
      if (Math.abs(cand.canon.length - row.gold.length) > 3) continue;
      if (lev(cand.canon, row.gold) > 4) continue;
      for (const [obs, truth] of alignPairs(cand.canon, row.gold)) {
        if (!obs || !truth || obs === truth) continue;
        confusion[obs] = confusion[obs] || {};
        confusion[obs][truth] = (confusion[obs][truth] || 0) + 1;
        rowTotals[obs] = (rowTotals[obs] || 0) + 1;
        pairsUsed += 1;
      }
    }
  }

  const trustedPlates = gold.map((g) => ({ canon: g.canon, country: g.country, year: g.year }));
  const model = {
    trainedAt: new Date().toISOString(),
    goldExamples: gold.length,
    datasetRows: dataset.length,
    trainRows: trainRows.length,
    testRows: testRows.length,
    confusionPairs: pairsUsed,
    templateHits,
    regions,
    positionChars,
    confusion,
    rowTotals,
    trustedPlates,
  };
  writeFileSync(MODEL_PATH, JSON.stringify(model, null, 1));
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
function priorScore(model, value) {
  const tpl = TEMPLATE_RE.find((t) => t.re.test(value));
  if (!tpl) return -6;
  let score = 0;
  const hits = model.templateHits[tpl.id] || 0;
  score += Math.log(1 + hits) * 0.35;
  const bags = model.positionChars[tpl.id];
  if (bags) {
    for (let i = 0; i < value.length && i < bags.length; i++) {
      const bag = bags[i];
      const total = Object.values(bag).reduce((a, b) => a + b, 0) || 0;
      if (total > 0) {
        const p = ((bag[value[i]] || 0) + 0.2) / (total + 2);
        score += Math.log(p) * 0.5;
      }
    }
  }
  const region = regionFromPlate(value);
  if (region) score += 1.6;
  else if (['RU', 'BY', 'KZ', 'UA', 'KG', 'UZ'].includes(tpl.country)) score -= 1.2;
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
  // Реестровый приор: если OCR-строка в пределах 2 правок от известного номера
  // (золотой пример), добавляем этот номер как кандидата с высокой уверенностью.
  // При равной дистанции выбираем более вероятный номер (формат, регион, год).
  const trusted = Array.isArray(model.trustedPlates) ? model.trustedPlates : [];
  function nearestTrusted(canon) {
    if (!canon || canon.length < 5) return null;
    let best = null;
    let bestD = 2;
    let bestScore = -Infinity;
    for (const tp of trusted) {
      if (!tp || !tp.canon) continue;
      if (Math.abs(tp.canon.length - canon.length) > 1) continue;
      if (country && tp.country && tp.country !== country) continue;
      if (year && tp.year && Math.abs(year - tp.year) > 3) continue;
      const d = lev(canon, tp.canon);
      if (d === 0) return tp.canon;
      if (d > 1) continue;
      let sc = priorScore(model, tp.canon) * 0.05;
      if (year && tp.year && Math.abs(year - tp.year) <= 5) sc += 0.3;
      if (d < bestD || (d === bestD && sc > bestScore)) { bestD = d; best = tp.canon; bestScore = sc; }
    }
    return best;
  }
  const augmented = [...candidates];
  for (const cand of candidates) {
    const canon = canonicalPlate(cand?.canon || cand);
    if (!canon) continue;
    const tp = nearestTrusted(canon);
    if (tp && tp !== canon) {
      augmented.push({ ...(cand || {}), canon: tp, crops: 1, hits: 1, _prior: true, _original: canon });
    }
  }
  const tries = [true, false]; // сначала кандидаты с подтверждением, потом остальные
  const workCandidates = augmented;
  // Консенсус: сколько разных кропов/фото подтверждают один и тот же канон.
  const support = new Map();
  for (const cand of workCandidates) {
    const c = canonicalPlate(cand.canon || cand);
    if (!c) continue;
    support.set(c, (support.get(c) || 0) + (cand.crops || 1));
  }
  let bestResult = null;
  let bestScore = -Infinity;
  for (const strongPass of tries) {
    for (const cand of workCandidates) {
      const canon = canonicalPlate(cand.canon || cand);
      if (!canon || canon.length < 5 || canon.length > 10) continue;
      const crops = cand.crops || 1;
      const hits = cand.hits || 1;
      const strong = crops >= 2 || (hits >= 2 && crops >= 1);
      if (strong !== strongPass) continue;

      const rawTpl = TEMPLATE_RE.find((t) => t.re.test(canon));
      if (rawTpl) {
        // Формат другой страны при известной стране — не готовый ответ: такую
        // строку можно взять только после правки под шаблон своей страны.
        const wantCountry = country ? classifyPlate(canon, country) : null;
        if (country && rawTpl.country !== 'CIS' && wantCountry && rawTpl.country !== wantCountry) continue;
        // Точное совпадение с версией номера: высокий приоритет, особенно при подтверждении.
        const s = 0.8 + (strong ? 2.0 : 0) + Math.min((support.get(canon) || 1) * 0.6, 1.8) + Math.min(hits * 0.25, 1.0) + canon.length * 0.001;
        if (s > bestScore) {
          bestScore = s;
          bestResult = {
            plate: formatPlate(canon),
            canon,
            country: classifyPlate(canon),
            template: rawTpl.id,
            correctedFrom: cand._prior ? (cand._original || null) : null,
            confidence: strong ? 'high' : 'medium',
            score: Number(s.toFixed(3)),
            variants: [],
          };
        }
        // Сильный подтверждённый номер не перебивается догадками, но сначала
        // сравниваем все сильные кандидаты этого прохода.
        continue;
      }

      // Неверный формат — пробуем исправить по модели.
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
        // Версия без единого золотого примера — только догадка: штрафуем.
        const known = (model.templateHits?.[tpl.id] || 0) > 0;
        const score = -fitted.cost + priorScore(model, fitted.value) * 0.45 + (known ? 0 : -1.5) + (strong ? 1.0 : 0);
        if (!best || score > best.score) best = { ...fitted, template: tpl.id, score };
      }
      if (best) {
        const s = best.score + Math.min((support.get(canon) || 1) * 0.2, 0.8);
        if (s > bestScore) {
          bestScore = s;
          bestResult = {
            plate: formatPlate(best.value),
            canon: best.value,
            country: classifyPlate(best.value),
            template: best.template,
            correctedFrom: canon,
            confidence: strong ? 'high' : 'medium',
            score: Number(s.toFixed(3)),
            variants: [],
          };
        }
      }
    }
    if (strongPass && bestResult && bestResult.confidence === 'high') return bestResult;
  }
  return bestResult;
}

function evaluate() {
  const model = loadModel() || train();
  const rows = readDataset(DATASET3).filter((r) => r.split === 'test');
  // «До» — старое распознавание на том же кадре (старые кропы, без модели).
  if (!rows.length) {
    console.log('Нет проверочной части датасета.');
    return;
  }
  const per = {};
  const ceil = { before: 0, after: 0 };
  const total = {
    n: 0, baseAnswered: 0, baseExact: 0, baseNear: 0, baseWrong: 0,
    modelAnswered: 0, modelExact: 0, modelNear: 0, modelWrong: 0,
  };
  const examples = [];
  for (const row of rows) {
    const gold = row.gold;
    if (!gold) continue;
    const key = row.country || 'нет страны';
    per[key] = per[key] || { n: 0, baseAnswered: 0, baseExact: 0, modelAnswered: 0, modelExact: 0 };
    per[key].n += 1;
    total.n += 1;
    // Так же, как в рабочем конвейере: берём только подтверждённые кропы.
    const beforeRow = { candidates: row.candidatesOld || [] };
    const beforeList = beforeRow.candidates.filter((c) => c.crops >= 2 || (c.hits >= 2 && c.crops >= 1));
    const confirmed = (row.candidates || []).filter((c) => c.crops >= 2 || (c.hits >= 2 && c.crops >= 1));
    const base = beforeList[0]?.canon || '';
    const baseDist = base ? lev(base, gold) : 99;
    const modelLOO = JSON.parse(JSON.stringify(model));
    modelLOO.trustedPlates = (modelLOO.trustedPlates || []).filter((tp) => tp.canon !== row.gold);
    const res = recognizeWithModel(modelLOO, row.candidates || [], { country: row.country, year: row.year });
    const modelCanon = res && res.confidence === 'high' ? res.canon : '';
    const modelDist = modelCanon ? lev(modelCanon, gold) : 99;
    // Потолок: есть ли верный номер вообще среди кандидатов OCR.
    if ((beforeRow?.candidates || []).some((c) => c.canon === gold)) ceil.before += 1;
    if ((row.candidates || []).some((c) => c.canon === gold)) ceil.after += 1;
    if (base) { total.baseAnswered += 1; per[key].baseAnswered += 1; }
    if (modelCanon) { total.modelAnswered += 1; per[key].modelAnswered += 1; }
    if (baseDist === 0) { total.baseExact += 1; per[key].baseExact += 1; }
    if (modelDist === 0) { total.modelExact += 1; per[key].modelExact += 1; }
    if (baseDist <= 1) total.baseNear += 1;
    if (modelDist <= 1) total.modelNear += 1;
    if (baseDist >= 2) total.baseWrong += 1;
    if (modelDist >= 2) total.modelWrong += 1;
    if (baseDist !== modelDist && examples.length < 25) {
      examples.push({ gold: row.goldDisplay, country: row.country, before: base ? formatPlate(base) : '—', after: modelCanon ? res.plate : '—', beforeDist: baseDist, afterDist: modelDist });
    }
  }
  const pct = (a, b) => (b ? Number(((a / b) * 100).toFixed(1)) : 0);
  const report = {
    generatedAt: new Date().toISOString(),
    modelTrainedAt: model.trainedAt,
    examples: total.n,
    before: {
      answered: total.baseAnswered,
      exact: total.baseExact,
      exactPct: pct(total.baseExact, total.n),
      precision: pct(total.baseExact, total.baseAnswered),
      within1: total.baseNear,
      within1Pct: pct(total.baseNear, total.n),
      farWrong: total.baseWrong,
    },
    after: {
      answered: total.modelAnswered,
      exact: total.modelExact,
      exactPct: pct(total.modelExact, total.n),
      precision: pct(total.modelExact, total.modelAnswered),
      within1: total.modelNear,
      within1Pct: pct(total.modelNear, total.n),
      farWrong: total.modelWrong,
    },
    candidateRecall: {
      before: ceil.before,
      beforePct: pct(ceil.before, total.n),
      after: ceil.after,
      afterPct: pct(ceil.after, total.n),
    },
    byCountry: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, {
      n: v.n,
      before: pct(v.baseExact, v.n),
      after: pct(v.modelExact, v.n),
      beforeAnswered: pct(v.baseExact, v.baseAnswered),
      afterAnswered: pct(v.modelExact, v.modelAnswered),
    }])),
    cases: examples,
  };
  writeFileSync(EVAL_OUT, JSON.stringify(report, null, 1));
  const line = (t, s) => console.log(`${t}: ${s}`);
  line('Проверочная выборка', `${total.n} машин`);
  line('Верный номер есть среди кандидатов', `до ${ceil.before} (${pct(ceil.before, total.n)}%), после ${ceil.after} (${pct(ceil.after, total.n)}%)`);
  line('До модели', `ответов ${total.baseAnswered}, точных ${total.baseExact} (${report.before.exactPct}% от всех, ${report.before.precision}% от ответов), ±1 символ ${report.before.within1Pct}%`);
  line('После модели', `ответов ${total.modelAnswered}, точных ${total.modelExact} (${report.after.exactPct}% от всех, ${report.after.precision}% от ответов), ±1 символ ${report.after.within1Pct}%`);
  for (const [k, v] of Object.entries(report.byCountry)) {
    line(`  ${k}`, `n=${v.n} до ${v.beforeAnswered}% / после ${v.afterAnswered}% точных среди ответов`);
  }
  return report;
}

const isEntryPoint = process.argv[1] && process.argv[1].endsWith('plate-model.mjs');
const cmd = isEntryPoint ? (process.argv[2] || 'train') : 'none';
if (cmd === 'train') {
  const model = train();
  console.log(`Обучено: золотых номеров ${model.goldExamples}, датасет ${model.datasetRows} (обучение ${model.trainRows}, проверка ${model.testRows}), пар ошибок OCR ${model.confusionPairs}`);
  console.log(`Шаблоны с данными: ${Object.entries(model.templateHits).map(([k, v]) => `${k}=${v}`).join(', ')}`);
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
  for (const tpl of TEMPLATE_RE) {
    if (country && tpl.country !== country) continue;
    if (Math.abs(tpl.classes.length - canon.length) > 2) continue;
    const fitted = fitTemplate(model, canon, tpl);
    if (!fitted) continue;
    let score = -fitted.cost + priorScore(model, fitted.value) * 0.45;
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
