import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { fetchBinary, pause } from './http.mjs';

/**
 * Auto.RIA (Украина) — открытые объявления о продаже Opel Rekord E.
 * Страница каталога отдаёт 20 ссылок на объявления; пагинация через ?page=N.
 * Из title объявления извлекаем: год, госномер (в скобках), город, кузов, объём.
 * Фото скачиваем с CDN riastatic.com.
 */

const BASE = 'https://auto.ria.com';
const LIST_URL = (page) => `${BASE}/car/opel/rekord/e-class/?page=${page}`;
const PHOTO_DIR = join(ROOT, 'public', 'images', 'autoria');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36';
const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

export const AUTORIA_SOURCE = {
  key: 'autoria',
  label: 'Auto.RIA (UA)',
  site: 'https://auto.ria.com',
};

const BODIES = {
  'седан': 'sedan4',
  'универсал': 'caravan5',
  'хетчбек': null,
  'купе': null,
};

// В заголовке город стоит в предложном падеже: «бу у Харькове».
const CITY_NOMINATIVE = {
  'Александрие': 'Александрия', 'Апостолово': 'Апостолово', 'Виннице': 'Винница',
  'Виноградове': 'Виноградов', 'Голованевске': 'Голованевск', 'Долинской': 'Долинская',
  'Запорожье': 'Запорожье', 'Карнауховке': 'Карнауховка', 'Киеве': 'Киев',
  'Коломые': 'Коломыя', 'Кропивницком': 'Кропивницкий', 'Луцке': 'Луцк',
  'Николаеве': 'Николаев', 'Новоархангельске': 'Новоархангельск', 'Одессе': 'Одесса',
  'Петриковке': 'Петриковка', 'Раздельной': 'Раздельная', 'Ровно': 'Ровно',
  'Смеле': 'Смела', 'Сумах': 'Сумы', 'Тернополе': 'Тернополь', 'Тульчине': 'Тульчин',
  'Ужгороде': 'Ужгород', 'Харькове': 'Харьков', 'Хмельницком': 'Хмельницкий',
  'Черновцах': 'Черновцы',
};

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru,uk' }, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseTitle(html) {
  const m = html.match(/<title>(.*?)<\/title>/i);
  if (!m) return null;
  return m[1].replace(/&#x2F;/g, '/').replace(/&amp;/g, '&').trim();
}

function parseItem(html, url) {
  const title = parseTitle(html);
  if (!title) return null;

  // год: «Опель Рекорд 1986»
  const yearMatch = title.match(/Рекорд\s+(\d{4})/i) || title.match(/Rekord\s+(\d{4})/i);
  const year = yearMatch ? Number(yearMatch[1]) : null;
  if (!year || year < 1977 || year > 1986) return null;

  // госномер: в скобках «(63583XO)» или «(АА 1234 ВВ)»
  const plateMatch = title.match(/\(([A-Za-zА-Яа-я0-9 ]{4,12})\)/);
  const plate = plateMatch ? plateMatch[1].trim() : null;

  // кузов
  const bodyMatch = title.match(/(седан|универсал|хетчбек|купе)/i);
  const bodyKey = bodyMatch ? bodyMatch[1].toLowerCase() : null;
  const body = (bodyKey && BODIES[bodyKey]) || 'sedan4';
  if (body === null) return null; // неподдерживаемый кузов

  // двигатель: «2.2 седан» или «2.2 л»
  const engMatch = title.match(/(?<![\d.])(\d[.,]\d{1,2})\s*(?:л\b|седан|универсал)/i);
  const displacement = engMatch ? Math.round(Number(engMatch[1].replace(',', '.')) * 1000) : null;
  const fuel = /дизел/i.test(title) ? 'diesel' : 'petrol';

  // город: «бу у Апостолово» (не «у» из слова «бу»)
  const cityMatch = title.match(/(?:^|\s)у\s+([А-Яа-яІіЇїЄєA-Za-z-]+)/);
  const cityRaw = cityMatch ? cityMatch[1] : null;
  const city = cityRaw ? (CITY_NOMINATIVE[cityRaw] || cityRaw) : null;

  // цена: «цена 1000 $»
  const priceMatch = title.match(/цена\s+(\d+)\s*\$/);
  const price = priceMatch ? Number(priceMatch[1]) : null;

  // VIN в заголовке: W0L…
  const vinMatch = title.match(/\bW0L[0-9A-Za-z]{14}\b/);
  const vin = vinMatch ? vinMatch[0] : null;

  // фото
  const photos = new Set();
  for (const m of html.matchAll(/https:\/\/cdn[0-9]\.riastatic\.com\/photosnew\/auto\/photo\/[^"']+\.jpg/g)) {
    photos.add(m[0]);
  }
  const photoList = [...photos];

  const idMatch = url.match(/auto_opel_rekord_(\d+)\.html/);
  const sourceId = idMatch ? idMatch[1] : null;

  return {
    source: AUTORIA_SOURCE.key,
    source_id: sourceId,
    source_url: url,
    series: year <= 1982 ? 'E1' : 'E2',
    year,
    body,
    doors: body === 'caravan5' ? 5 : 4,
    engine_label: displacement ? `${(displacement / 1000).toFixed(1)}${fuel === 'diesel' ? ' D' : ''}` : null,
    engine_code: null,
    displacement,
    power: null,
    fuel,
    transmission: null,
    drivetrain: 'RWD',
    color_name: null,
    color_hex: null,
    country: 'Украина',
    city,
    price,
    currency: price != null ? 'USD' : null,
    mileage: null,
    status: 'for_sale',
    vin,
    plate: plate ? plate.replace(/\s+/g, ' ').trim() : null,
    owner: null,
    notes: `Auto.RIA (UA): ${title}`,
    features: [],
    photos: [],
    _photos: photoList,
    demo: false,
  };
}

async function downloadPhoto(url, carId, index) {
  await mkdir(PHOTO_DIR, { recursive: true });
  const filename = `${carId}-${index}.jpg`;
  const local = join(PHOTO_DIR, filename);
  const publicPath = `/images/autoria/${filename}`;
  if (existsSync(local)) return publicPath;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    let buffer;
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'image/*' }, signal: controller.signal });
      if (!res.ok) return null;
      buffer = Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
    if (!buffer || !buffer.length || buffer.length > MAX_PHOTO_BYTES) return null;
    await writeFile(local, buffer);
    await pause(200);
    return publicPath;
  } catch {
    return null;
  }
}

export async function collectAutoRia({ onProgress } = {}) {
  const items = [];
  const skipped = [];
  const seen = new Set();
  const carUrls = new Set();

  // Собираем ссылки по страницам.
  let page = 1;
  let emptyStreak = 0;
  while (emptyStreak < 2 && page <= 50) {
    onProgress?.(`Auto.RIA: страница ${page}…`);
    let html;
    try {
      html = await fetchHtml(LIST_URL(page));
    } catch (err) {
      onProgress?.(`Auto.RIA: страница ${page} — ${err.message}`);
      break;
    }
    const found = [...html.matchAll(/https:\/\/auto\.ria\.com\/auto_opel_rekord_\d+\.html/g)].map((m) => m[0]);
    const uniq = [...new Set(found)];
    if (uniq.length === 0) {
      emptyStreak++;
    } else {
      emptyStreak = 0;
      for (const u of uniq) carUrls.add(u);
    }
    page++;
    await pause(500);
  }

  onProgress?.(`Auto.RIA: найдено ${carUrls.size} объявлений`);

  for (const url of carUrls) {
    if (seen.has(url)) continue;
    seen.add(url);
    let html;
    try {
      html = await fetchHtml(url);
    } catch (err) {
      onProgress?.(`Auto.RIA: ${url} — ${err.message}`);
      continue;
    }
    const record = parseItem(html, url);
    if (!record) {
      skipped.push(url);
      continue;
    }

    const photos = [];
    const rawPhotos = record._photos || [];
    delete record._photos;
    for (const [i, purl] of rawPhotos.slice(0, MAX_PHOTOS).entries()) {
      try {
        const local = await downloadPhoto(purl, record.source_id, i);
        if (local) photos.push({ url: local, year: null, caption: 'фото Auto.RIA', kind: 'listing' });
        await pause(200);
      } catch (err) {
        onProgress?.(`Auto.RIA: фото ${record.source_id} — ${err.message}`);
      }
    }
    record.photos = photos;
    items.push(record);
    await pause(400);
  }

  const e1 = items.filter((i) => i.series === 'E1').length;
  const withPhotos = items.filter((i) => (i.photos || []).length > 0).length;
  return {
    items,
    detail: `Auto.RIA (UA): ${items.length} машин (E1 — ${e1}, E2 — ${items.length - e1}), с фото — ${withPhotos}, пропущено ${skipped.length}`,
    skipped,
  };
}
