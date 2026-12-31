import { REGION_CODES } from './region-codes.mjs';
import { SU_REGIONS, suRegionFromCode } from './su-region-codes.mjs';
import {
  UA_REGIONS, KZ_REGIONS, KZ_OLD_REGIONS, KG_REGIONS, KG_OLD_REGIONS,
  uzRegion, amRegion, AZ_REGIONS, MD_REGIONS,
} from './region-codes-cis.mjs';

const CYR_LATIN = {
  A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', N: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х', I: 'І',
  // Остальные латинские буквы часто попадают из старых записей и OCR.
  // Приводим их к кириллическим двойникам, чтобы номер сравнивался одинаково.
  D: 'Д', F: 'Ф', G: 'Г', J: 'Л', L: 'Л', Q: 'О', S: 'С', U: 'Ц', V: 'В', W: 'Ш', Z: 'З', R: 'Р',
};

let workerPromise = null;

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      return createWorker('rus+eng');
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export function normalizePlate(value) {
  if (value === undefined || value === null) return null;
  let s = String(value).toUpperCase().replace(/\s+/g, ' ').trim();
  if (!s) return null;
  s = s.replace(/[A-Z]/g, (ch) => CYR_LATIN[ch] || ch);
  // Привести к каноническому формату страны (пробелы/дефисы), если номер распознан.
  const canon = s.replace(/[^0-9A-ZА-ЯЁІЇЄҐ]/g, '');
  const country = classifyPlate(canon);
  if (country) {
    const formatted = formatPlate(canon);
    if (formatted) return formatted;
  }
  return s;
}

// Поиск кандидатов российских номеров в произвольном тексте.
export function findPlates(text) {
  if (!text) return [];
  const normalized = normalizePlate(text);
  const out = new Set();
  // Формат частного авто: Б 123 ВГ 77 (1 буква, 3 цифры, 2 буквы, 2-3 цифры региона)
  const re1 = /[АВЕКМНОРСТУХABEKMHOPCTYX]\s*\d{3}\s*[АВЕКМНОРСТУХABEKMHOPCTYX]{2}\s*\d{2,3}/g;
  // Новый формат: Б 1234 77
  const re2 = /[АВЕКМНОРСТУХABEKMHOPCTYX]\s*\d{4}\s*\d{2,3}/g;
  // Транзит/такси и пр. — просто последовательность
  for (const re of [re1, re2]) {
    for (const m of normalized.matchAll(re)) {
      out.add(m[0].replace(/\s+/g, ' ').trim());
    }
  }
  return [...out];
}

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

export async function recognizePlate(buffer, hints = []) {
  const worker = await getWorker();
  const psms = ['7', '8', '6', '11', '13'];
  const results = [];
  for (const psm of psms) {
    try {
      const { data } = await worker.recognize(buffer, { tessedit_pageseg_mode: psm });
      const text = (data?.text || '').trim();
      const plates = findPlates(text);
      results.push({ psm, text, plates });
      if (plates.length) break;
    } catch {
      // ignore and try next
    }
  }
  // Prefer a result that yielded plate candidates; otherwise the longest text.
  const best = results.find((r) => r.plates.length) || results.sort((a, b) => b.text.length - a.text.length)[0] || { text: '', plates: [] };
  let plates = best.plates || [];
  if (Array.isArray(hints) && hints.length) {
    plates = plates.map((p) => {
      const canon = canonicalPlate(p);
      let bestHint = null;
      let bestDist = 2;
      for (const h of hints) {
        const d = lev(canonicalPlate(h), canon);
        if (d < bestDist) { bestDist = d; bestHint = h; }
      }
      return bestDist === 0 && bestHint ? bestHint : p;
    });
  }
  return { text: best.text, plates, tried: results.map((r) => ({ psm: r.psm, plates: r.plates })) };
}

// --- Номера стран СНГ и старые форматы -------------------------------------
// В реестре много машин из СНГ, поэтому кроме российского формата нужно
// распознавать белорусские, казахстанские, киргизские, украинские и советские
// номера. Все шаблоны проверяются по «канонической» строке: только буквы и
// цифры, латиница уже переведена в кириллицу.
const PL_LETTER = '[А-ЯЁІЇЄҐ]';
const RU_LETTER = '[АВЕКМНОРСТУХ]';
const PLATE_RULES = [
  { country: 'RU', re: /^[АВЕКМНОРСТУХ]\d{3}[АВЕКМНОРСТУХ]{2}\d{2,3}$/ },
  { country: 'RU', re: /^[АВЕКМНОРСТУХ]\d{4}\d{2,3}$/ },
  // Транзит, такси и мото/прицеп РФ.
  { country: 'RU', re: new RegExp(`^${PL_LETTER}{2}\\d{6}$`) },
  { country: 'RU', re: new RegExp(`^${PL_LETTER}{2}\\d{3}${PL_LETTER}\\d{2}$`) },
  { country: 'RU', re: new RegExp(`^${RU_LETTER}\\d{2}${RU_LETTER}{2}\\d{3}$`) },
  { country: 'BY', re: /^\d{4}[АВЕКМНОРСТУХІ]{2}\d$/ },
  { country: 'BY', re: /^\d{4}[А-ЯЁІЇЄҐ]{2}$/ },
  { country: 'BY', re: new RegExp(`^\\d${PL_LETTER}{3}\\d{4}$`) },
  { country: 'KZ', re: /^\d{3}[А-ЯЁІЇЄҐ]{3}\d{2}$/ },
  { country: 'KZ', re: new RegExp(`^${PL_LETTER}\\d{3}${PL_LETTER}{3}$`) },
  { country: 'KG', re: /^\d{4}[А-ЯЁІЇЄҐ]{2}\d{2}$/ },
  { country: 'KG', re: new RegExp(`^${PL_LETTER}\\d{4}${PL_LETTER}$`) },
  { country: 'UA', re: /^[А-ЯЁІЇЄҐ]{2}\d{4}[А-ЯЁІЇЄҐ]{2}$/ },
  { country: 'UA', re: /^\d{7}[А-ЯЁІЇЄҐ]{2}$/ },
  { country: 'UA', re: /^\d{5}[А-ЯЁІЇЄҐ]{2}\d$/ },
  { country: 'UA', re: /^\d{5}[А-ЯЁІЇЄҐ]{2}$/ },
  // Старые постсоветские: X 1234 YZ (РФ/Украина/Беларусь/Казахстан и др.).
  { country: 'CIS', re: new RegExp(`^${PL_LETTER}\\d{4}${PL_LETTER}{2}$`) },
  // Старый российский/украинский с пятью цифрами: В 309-45 ВО.
  { country: 'RU', re: new RegExp(`^${PL_LETTER}\\d{5}${PL_LETTER}{2}$`) },
  { country: 'SU', re: new RegExp(`^\\d{4}${PL_LETTER}{3}$`) },
  { country: 'SU', re: new RegExp(`^${PL_LETTER}{2}\\d{4}$`) },
  { country: 'UZ', re: new RegExp(`^\\d{2}${PL_LETTER}\\d{3}${PL_LETTER}{2}$`) },
  { country: 'UZ', re: new RegExp(`^\\d{2}${PL_LETTER}\\d{4}$`) },
  { country: 'UZ', re: new RegExp(`^\\d{5}${PL_LETTER}{3}$`) },
  { country: 'AM', re: new RegExp(`^\\d{2}${PL_LETTER}{2}\\d{3}$`) },
  { country: 'AZ', re: new RegExp(`^\\d{2}${PL_LETTER}{2}\\d{3}$`) },
  { country: 'MD', re: new RegExp(`^${PL_LETTER}{2}\\d{3}${PL_LETTER}{3}$`) },
  { country: 'MD', re: new RegExp(`^${PL_LETTER}{3}\\d{3}$`) },
  { country: 'MD', re: new RegExp(`^${PL_LETTER}\\d{3}${PL_LETTER}{2}$`) },
];

export function canonicalPlate(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .toUpperCase()
    .replace(/[^0-9A-ZА-ЯЁІЇЄҐ]/g, '')
    .replace(/[A-Z]/g, (ch) => CYR_LATIN[ch] || ch);
}

export function countryFromName(name) {
  if (!name) return null;
  const s = String(name).trim().toLowerCase();
  if (s.includes('росс') || s === 'ru') return 'RU';
  if (s.includes('белар') || s === 'by') return 'BY';
  if (s.includes('украин') || s === 'ua') return 'UA';
  if (s.includes('казах') || s === 'kz') return 'KZ';
  if (s.includes('кирг') || s.includes('кырг') || s === 'kg') return 'KG';
  if (s.includes('узбек') || s === 'uz') return 'UZ';
  if (s.includes('молдов') || s === 'md') return 'MD';
  if (s.includes('армен') || s === 'am') return 'AM';
  if (s.includes('азерб') || s === 'az') return 'AZ';
  if (s.includes('ссср') || s === 'su' || s.includes('ussr') || s.includes('совет')) return 'SU';
  return null;
}

export function classifyPlate(canon, countryHint = null) {
  const hinted = countryFromName(countryHint);
  if (hinted) return hinted;
  for (const rule of PLATE_RULES) if (rule.re.test(canon)) return rule.country;
  return null;
}

/** Показать канонический номер в привычном виде (с пробелами по формату страны). */
export function formatPlate(canon) {
  const c = canonicalPlate(canon);
  if (!c) return '';
  const country = classifyPlate(c);
  const L = '[А-ЯЁІЇЄҐ]';
  if (new RegExp(`^${L}{2}\\d{3}${L}\\d{2}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 5)} ${c[5]} ${c.slice(6)}`;
  if (new RegExp(`^${L}{2}\\d{6}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 6)} ${c.slice(6)}`;
  if (new RegExp(`^${L}\\d{2}${L}{2}\\d{3}$`).test(c)) return `${c[0]} ${c.slice(1, 3)} ${c.slice(3, 5)} ${c.slice(5)}`;
  if (/^[АВЕКМНОРСТУХ]\d{3}[АВЕКМНОРСТУХ]{2}\d{2,3}$/.test(c)) return `${c[0]} ${c.slice(1, 4)} ${c.slice(4, 6)} ${c.slice(6)}`;
  if (/^\d{4}[А-ЯЁІЇЄҐ]{2}\d$/.test(c)) return `${c.slice(0, 4)} ${c.slice(4, 6)}-${c.slice(6)}`;
  if (/^\d{4}[А-ЯЁІЇЄҐ]{2}$/.test(c)) return `${c.slice(0, 4)} ${c.slice(4)}`;
  if (new RegExp(`^\\d${L}{3}\\d{4}$`).test(c)) return `${c.slice(0, 4)} ${c.slice(4)}`;
  if (/^\d{3}[А-ЯЁІЇЄҐ]{3}\d{2}$/.test(c)) return `${c.slice(0, 3)} ${c.slice(3, 6)} ${c.slice(6)}`;
  if (new RegExp(`^${L}\\d{3}${L}{3}$`).test(c)) return `${c[0]} ${c.slice(1, 4)} ${c.slice(4)}`;
  if (/^\d{4}[А-ЯЁІЇЄҐ]{2}\d{2}$/.test(c)) return `${c.slice(0, 4)} ${c.slice(4, 6)} ${c.slice(6)}`;
  if (new RegExp(`^${L}\\d{4}${L}$`).test(c)) return `${c[0]} ${c.slice(1, 5)} ${c[5]}`;
  if (/^[А-ЯЁІЇЄҐ]{2}\d{4}[А-ЯЁІЇЄҐ]{2}$/.test(c)) return `${c.slice(0, 2)} ${c.slice(2, 6)} ${c.slice(6)}`;
  if (new RegExp(`^\\d{7}${L}{2}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 5)} ${c.slice(5, 7)} ${c.slice(7)}`;
  if (new RegExp(`^\\d{5}${L}{2}\\d$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 5)} ${c.slice(5)}`;
  if (new RegExp(`^\\d{5}${L}{2}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 5)} ${c.slice(5)}`;
  if (new RegExp(`^${L}\\d{4}${L}{2}$`).test(c)) return `${c[0]} ${c.slice(1, 5)} ${c.slice(5)}`;
  if (new RegExp(`^${L}\\d{5}${L}{2}$`).test(c)) return `${c[0]} ${c.slice(1, 4)}-${c.slice(4, 6)} ${c.slice(6)}`;
  if (new RegExp(`^\\d{4}${L}{3}$`).test(c)) return `${c.slice(0, 2)}-${c.slice(2, 4)} ${c.slice(4)}`;
  if (new RegExp(`^${L}{2}\\d{4}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 4)}-${c.slice(4)}`;
  if (new RegExp(`^\\d{2}${L}\\d{3}${L}{2}$`).test(c)) return `${c.slice(0, 2)} ${c[2]} ${c.slice(3, 6)} ${c.slice(6)}`;
  if (new RegExp(`^\\d{2}${L}\\d{4}$`).test(c)) return `${c.slice(0, 2)} ${c[2]} ${c.slice(3)}`;
  if (new RegExp(`^\\d{5}${L}{3}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 5)} ${c.slice(5)}`;
  if (new RegExp(`^\\d{2}${L}{2}\\d{3}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 4)} ${c.slice(4)}`;
  if (new RegExp(`^${L}{2}\\d{3}${L}{3}$`).test(c)) return `${c.slice(0, 2)} ${c.slice(2, 5)} ${c.slice(5)}`;
  if (new RegExp(`^${L}{3}\\d{3}$`).test(c)) return `${c.slice(0, 3)} ${c.slice(3)}`;
  if (new RegExp(`^${L}\\d{3}${L}{2}$`).test(c)) return `${c[0]} ${c.slice(1, 4)} ${c.slice(4)}`;
  if (country === 'SU') return `${c.slice(0, 2)}-${c.slice(2, 4)} ${c.slice(4)}`;
  return c;
}

/**
 * Все номера СНГ, которые удалось найти в тексте (обычно это вывод OCR).
 * Возвращает записи { canon, country, display, count }.
 */
export function findPlatesAny(text) {
  if (!text) return [];
  const lines = String(text).split(/\n+/);
  const tokens = [];
  for (const line of lines) {
    const t = canonicalPlate(line);
    if (t.length >= 5 && t.length <= 12) tokens.push(t);
  }
  const joined = canonicalPlate(text);
  const hits = new Map();
  const add = (canon) => {
    const country = classifyPlate(canon);
    if (!country) return;
    const prev = hits.get(canon);
    if (prev) prev.count += 1;
    else hits.set(canon, { canon, country, display: formatPlate(canon), count: 1 });
  };
  for (const t of tokens) add(t);
  for (let i = 0; i + 1 < tokens.length; i++) {
    const pair = tokens[i] + tokens[i + 1];
    if (pair.length <= 11) add(pair);
  }
  // Плата может быть разорвана переносом строки — проверяем окна по всей строке.
  for (const len of [7, 8, 9]) {
    for (let i = 0; i + len <= Math.min(joined.length, 400); i++) add(joined.slice(i, i + len));
  }
  return [...hits.values()].sort((a, b) => b.count - a.count);
}

export function plateSearchLinks(plate) {
  const q = encodeURIComponent(plate);
  const qPlain = encodeURIComponent(String(plate).replace(/\s+/g, ''));
  return [
    { label: 'OldCarFoto.ru — поиск по номеру (нужен вход на сайт)', url: `https://oldcarfoto.ru/search.php?main=1&num=${q}&cid=0` },
    { label: 'OldCarFoto.ru — списки моделей E1/E2 (открытые)', url: 'https://oldcarfoto.ru/list.php?mid=335' },
    { label: 'Nomerogram.ru — главная (поиск через форму на сайте)', url: 'https://nomerogram.ru/' },
    { label: 'Nomerogram.ru — поиск через Google', url: `https://www.google.com/search?q=site:nomerogram.ru+${qPlain}` },
    { label: 'OldCarFoto.ru — поиск через Google', url: `https://www.google.com/search?q=site:oldcarfoto.ru+${qPlain}` },
    { label: 'AvtoBot.net', url: 'https://avtobot.net/' },
    { label: 'Yandex (поиск по номеру)', url: `https://yandex.ru/search/?text=${q}` },
    { label: 'Google (поиск по номеру)', url: `https://www.google.com/search?q=${q}` },
  ];
}
// --- Регион по номерному знаку ------------------------------------------------
// Для машин, у которых регион (город/субъект) не определён, можно получить его
// по коду региона в конце ГРЗ. Возвращает { code, region, country } или null.

const BY_REGIONS = {
  '1': 'Минская область',
  '2': 'Брестская область',
  '3': 'Витебская область',
  '4': 'Гомельская область',
  '5': 'Гродненская область',
  '6': 'Могилёвская область',
  '7': 'г. Минск',
};

export function regionFromPlate(value, countryHint = null) {
  const canon = canonicalPlate(value);
  if (!canon) return null;
  const rawNorm = String(value || '').toUpperCase().replace(/\s+/g, '');
  const country = classifyPlate(canon, countryHint);
  if (country === 'RU') {
    for (const len of [3, 2]) {
      if (canon.length < len) continue;
      const code = canon.slice(-len);
      if (!/^\d+$/.test(code)) continue;
      if (REGION_CODES[code]) return { code, region: REGION_CODES[code], country: 'RU' };
      if (code.length === 3 && REGION_CODES[code.slice(-2)] && code.startsWith('0')) {
        const c2 = code.slice(-2);
        if (REGION_CODES[c2]) return { code: c2, region: REGION_CODES[c2], country: 'RU' };
      }
    }
    return null;
  }
  if (country === 'BY') {
    const m = canon.match(/(\d)$/);
    if (m && BY_REGIONS[m[1]]) return { code: m[1], region: BY_REGIONS[m[1]], country: 'BY' };
    return null;
  }
  if (country === 'UA') {
    // Код региона — первые две буквы номера.
    const m = canon.match(/^([А-ЯЁІЇЄҐ]{2})/);
    if (m && UA_REGIONS[m[1]]) return { code: m[1], region: UA_REGIONS[m[1]], country: 'UA' };
    return null;
  }
  if (country === 'KZ') {
    // Новый формат: 123ABC02 — последние две цифры.
    const m2 = canon.match(/(\d{2})$/);
    if (m2 && KZ_REGIONS[m2[1]]) return { code: m2[1], region: KZ_REGIONS[m2[1]], country: 'KZ' };
    // Старый формат: буква в начале (по исходному написанию).
    const m1 = rawNorm.match(/^([A-ZА-ЯЁІЇЄҐ])/);
    if (m1 && KZ_OLD_REGIONS[m1[1]]) return { code: m1[1], region: KZ_OLD_REGIONS[m1[1]], country: 'KZ' };
    return null;
  }
  if (country === 'KG') {
    // Новый формат: 01 1234 AB — первые две цифры.
    const m2 = canon.match(/^(\d{2})/);
    if (m2 && KG_REGIONS[m2[1]]) return { code: m2[1], region: KG_REGIONS[m2[1]], country: 'KG' };
    // Старый формат: буква в начале (по исходному написанию).
    const m1 = rawNorm.match(/^([A-ZА-ЯЁІЇЄҐ])/);
    if (m1 && KG_OLD_REGIONS[m1[1]]) return { code: m1[1], region: KG_OLD_REGIONS[m1[1]], country: 'KG' };
    return null;
  }
  if (country === 'UZ') {
    const m = canon.match(/^(\d{2})/);
    if (m) {
      const r = uzRegion(m[1]);
      if (r) return { code: m[1], region: r, country: 'UZ' };
    }
    return null;
  }
  if (country === 'AM') {
    const m = canon.match(/^(\d{2})/);
    if (m) {
      const r = amRegion(m[1]);
      if (r) return { code: m[1], region: r, country: 'AM' };
    }
    return null;
  }
  if (country === 'AZ') {
    const m = canon.match(/^(\d{2})/);
    if (m && AZ_REGIONS[m[1]]) return { code: m[1], region: AZ_REGIONS[m[1]], country: 'AZ' };
    return null;
  }
  if (country === 'MD') {
    // Код региона — ведущие буквы до первой цифры (латиница или кириллица).
    const m = rawNorm.match(/^([A-ZА-ЯЁІЇЄҐ]{1,2})/);
    if (!m) return null;
    const code = m[1].split('').map((ch) => {
      for (const [lat, cyr] of Object.entries(CYR_LATIN)) if (cyr === ch) return lat;
      return ch;
    }).join('');
    if (MD_REGIONS[code]) return { code, region: MD_REGIONS[code], country: 'MD' };
    return null;
  }
  if (country === 'SU') {
    const tr = (s) => String(s).replace(/І/g,'И').replace(/Ї/g,'И').replace(/Є/g,'Е').replace(/Ґ/g,'Г');
    // 1980–1991: X NNNN YY — регион = последние две буквы.
    let m = canon.match(/^[А-ЯЁІЇЄҐ]\d{4}([А-ЯЁІЇЄҐ]{2})$/);
    if (m) {
      const tail3 = canon.slice(-3);
      if (tail3 === 'МАС') return { code: 'МАС', region: 'Москва', country: 'SU' };
      const code = tr(m[1]);
      const info = suRegionFromCode(code);
      if (info) return { code, region: info.region, country: 'SU' };
    }
    // 1959–1980: NNNN LLL — регион = первые две буквы суффикса.
    m = canon.match(/^\d{4}([А-ЯЁІЇЄҐ]{3})$/);
    if (m) {
      const suffix = m[1];
      if (suffix === 'МАС') return { code: 'МАС', region: 'Москва', country: 'SU' };
      const code = tr(suffix.slice(0, 2));
      const info = suRegionFromCode(code);
      if (info) return { code, region: info.region, country: 'SU' };
    }
    // 1936 формат: LLL NNNN — регион = первые две буквы.
    m = canon.match(/^([А-ЯЁІЇЄҐ]{3})\d{4}$/);
    if (m) {
      const prefix = m[1];
      const code = tr(prefix.slice(0, 2));
      const info = suRegionFromCode(code);
      if (info) return { code, region: info.region, country: 'SU' };
    }
    // Общий случай: только если код после транслитерации реально есть в справочнике.
    const letters = tr(canon.replace(/[^А-ЯЁІЇЄҐ]/g, ''));
    if (letters.length >= 2) {
      for (const cand of [letters.slice(-2), letters.slice(0, 2)]) {
        const info = suRegionFromCode(cand);
        if (info) return { code: cand, region: info.region, country: 'SU' };
      }
    }
    return null;
  }
  return null;
}
