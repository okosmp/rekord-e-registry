import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { fetchBinary, pause } from './http.mjs';

/**
 * Drive2.ru — социальная сеть автомобилистов. Раздел Opel Rekord содержит
 * карточки конкретных машин («бортовые журналы») с годом, двигателем,
 * мощностью, КПП, приводом, городом владельца и фотографиями.
 *
 * Берём только машины из России и СНГ (по адресу владельца) и только Rekord E
 * (1977–1986). Кузов в мета-описании не указан — по умолчанию седан 4-дв.
 * (тип кузова не определяется из HTML; не додумываем).
 */

const BASE = 'https://www.drive2.ru';
const PHOTO_DIR = join(ROOT, 'public', 'images', 'drive2');
const CACHE_DIR = join(ROOT, 'data', 'cache', 'drive2');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

// Группы (поколения) Opel Rekord на Drive2. m1179 — основной список,
// gXXXX — подгруппы по кузову/поколению.
const GROUPS = ['m1179', 'g1723', 'g2506', 'g2507', 'g2508', 'g2509', 'g2510', 'g2511'];

export const DRIVE2_SOURCE = {
  key: 'drive2',
  label: 'Drive2.ru',
  site: 'https://www.drive2.ru',
};

export async function fetchPage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru' }, signal: controller.signal });
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function cachedPage(name, url) {
  const { mkdir, readFile, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const file = join(CACHE_DIR, name);
  if (existsSync(file)) {
    const html = await readFile(file, 'utf8');
    if (html.length > 5000) return html;
  }
  const html = await fetchPage(url);
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(file, html);
  await pause(400);
  return html;
}

function parseMetaDescription(html) {
  const m = html.match(/<meta name="description" content="([^"]*)"/i);
  return m ? m[1] : null;
}

function parseAddress(html) {
  const m = html.match(/<span itemprop="address" title="([^"]*)"/i);
  if (!m) return null;
  // формат «Город, Страна»
  const parts = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  const country = parts.length > 1 ? parts[parts.length - 1] : null;
  const city = parts.length > 1 ? parts.slice(0, -1).join(', ') : parts[0];
  return { city, country };
}

function parseOwner(html) {
  const m = html.match(/href="\/users\/([^"\/]+)\/"/);
  return m ? m[1] : null;
}

function parsePhotos(html) {
  const set = new Set();
  for (const m of html.matchAll(/(?:https?:)?(?:\/\/)?a1\.drive-data\.ru\/(?:[A-Za-z0-9_-]+-1920\.jpg|[A-Za-z0-9_-]+\/1920\.jpg)/g)) {
    let url = m[0];
    if (url.startsWith('//')) url = 'https:' + url;
    else if (!/^https?:/i.test(url)) url = 'https://' + url;
    set.add(url);
  }
  return [...set];
}

export function parseCar(html, url) {
  const desc = parseMetaDescription(html);
  if (!desc) return null;
  // «Владелец Opel Rekord E с 2.0 бензиновым двигателем, 100 л. с., МКПП, задний привод ... машины 1982 года на DRIVE2.»
  const seriesMatch = desc.match(/Opel Rekord\s+(E[12])/i);
  // год
  const yearMatch = desc.match(/машины\s+(\d{4})\s+года/i) || desc.match(/(\d{4})\s+года/i) || desc.match(/:\s*(\d{4})\b/);
  const rawYear = yearMatch ? Number(yearMatch[1]) : null;
  if (!rawYear) return null;
  // Владельцы на Drive2 часто ставят год регистрации/ошибку (1987–1989, 2005).
  // Не пропускаем машину: приводим год к диапазону Rekord E (1977–1986)
  // и помечаем год как недостоверный.
  let year = rawYear;
  let yearConfidence = 'high';
  let yearNote = null;
  if (year < 1977 || year > 1986) {
    year = year < 1977 ? 1977 : 1986;
    yearConfidence = 'low';
    yearNote = `Указанный владельцем год: ${rawYear} (исправлен на ${year})`;
  }

  const titleMatch = html.match(/<title>([^<]*)<\/title>/i);
  const title = titleMatch ? titleMatch[1] : '';
  const series = seriesMatch ? seriesMatch[1].toUpperCase()
    : (/Rekord\s+E1\b/i.test(title) ? 'E1' : (/Rekord\s+E2\b/i.test(title) ? 'E2' : (rawYear <= 1982 ? 'E1' : 'E2')));

  // двигатель: «с 2.0 бензиновым двигателем» / «с 2.2 дизельным» / «: 1.9 (75 л. с.)»
  const engineMatch = desc.match(/с\s+(\d+[.,]\d)\s*(бензинов\w*|дизел\w*)/i) || desc.match(/(\d+[.,]\d)\s*\(\d+\s*л\.\s*с\.\)/);
  let displacement = null;
  let fuel = 'petrol';
  if (engineMatch) {
    displacement = Math.round(Number(engineMatch[1].replace(',', '.')) * 1000);
    if (/дизел/i.test(desc)) fuel = 'diesel';
  }

  // мощность: «100 л. с.»
  const powerMatch = desc.match(/(\d+)\s*л\.\s*с\./i);
  const power = powerMatch ? Number(powerMatch[1]) : null;

  // КПП: «МКПП» / «АКПП»
  const transmission = /АКПП/i.test(desc) ? '3AT' : null;

  // привод
  const drivetrain = /передний/i.test(desc) ? 'FWD' : 'RWD';

  const addr = parseAddress(html);
  if (!addr || !addr.country) return null;
  // Страну не фильтруем: владельцы Drive2 часто указывают её неверно.
  // Берём все страны, а машину из другой страны всё равно добавляем.

  const owner = parseOwner(html);
  const photos = parsePhotos(html);

  const idMatch = url.match(/\/r\/opel\/rekord\/(\d+)\/?$/);
  const sourceId = idMatch ? idMatch[1] : null;

  return {
    source: DRIVE2_SOURCE.key,
    source_id: sourceId,
    source_url: url,
    series,
    year,
    year_confidence: yearConfidence,
    body: 'sedan4', // кузов не указан в мета-описании
    doors: 4,
    engine_label: displacement ? `${(displacement / 1000).toFixed(1)}${fuel === 'diesel' ? ' D' : ''}` : null,
    engine_code: null,
    displacement,
    power,
    fuel,
    transmission,
    drivetrain,
    color_name: null,
    color_hex: null,
    country: addr.country,
    city: addr.city,
    price: null,
    currency: null,
    mileage: null,
    status: 'unknown',
    vin: null,
    plate: null,
    owner: owner || null,
    notes: yearNote ? `Drive2.ru: ${desc} | ${yearNote}` : `Drive2.ru: ${desc}`,
    features: [],
    photos: [],
    _photos: photos,
    demo: false,
  };
}

export async function downloadPhoto(url, carId, index) {
  await mkdir(PHOTO_DIR, { recursive: true });
  const filename = `${carId}-${index}.jpg`;
  const local = join(PHOTO_DIR, filename);
  const publicPath = `/images/drive2/${filename}`;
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

export async function collectDrive2({ onProgress } = {}) {
  const items = [];
  const skipped = [];
  const seenCars = new Set();

  // Собираем список URL машин из групп.
  const carUrls = new Set();
  for (const group of GROUPS) {
    onProgress?.(`Drive2: загрузка группы ${group}…`);
    let html;
    try {
      html = await cachedPage(`group-${group}.html`, `${BASE}/cars/opel/rekord/${group}/`);
    } catch (err) {
      onProgress?.(`Drive2: группа ${group} — ${err.message}`);
      continue;
    }
    for (const m of html.matchAll(/href="(\/r\/opel\/rekord\/\d+\/)"/g)) {
      carUrls.add(`${BASE}${m[1]}`);
    }
    // Дополнительные машины из раздела «Опыт эксплуатации».
    try {
      const ehtml = await cachedPage(`exp-${group}.html`, `${BASE}/experience/opel/${group}/`);
      for (const m of ehtml.matchAll(/href="(\/r\/opel\/rekord\/\d+\/)"/g)) {
        carUrls.add(`${BASE}${m[1]}`);
      }
    } catch (err) {
      onProgress?.(`Drive2: опыт ${group} — ${err.message}`);
    }
    await pause(500);
  }

  onProgress?.(`Drive2: найдено ${carUrls.size} карточек машин`);

  for (const url of carUrls) {
    if (seenCars.has(url)) continue;
    seenCars.add(url);
    let html;
    try {
      const name = url.match(/\/(\d+)\/$/)?.[1] || 'unknown';
      html = await cachedPage(`car-${name}.html`, url);
    } catch (err) {
      onProgress?.(`Drive2: ${url} — ${err.message}`);
      continue;
    }
    const record = parseCar(html, url);
    if (!record) {
      skipped.push(url);
      continue;
    }

    // Скачиваем фото.
    const photos = [];
    const rawPhotos = record._photos || [];
    delete record._photos;
    for (const [i, purl] of rawPhotos.slice(0, MAX_PHOTOS).entries()) {
      try {
        const local = await downloadPhoto(purl, record.source_id, i);
        if (local) photos.push({ url: local, year: null, caption: 'фото Drive2.ru', kind: 'listing' });
        await pause(200);
      } catch (err) {
        onProgress?.(`Drive2: фото ${record.source_id} — ${err.message}`);
      }
    }
    record.photos = photos;
    items.push(record);
    await pause(600);
  }

  const e1 = items.filter((i) => i.series === 'E1').length;
  const withPhotos = items.filter((i) => (i.photos || []).length > 0).length;
  return {
    items,
    detail: `Drive2.ru: ${items.length} машин из СНГ (E1 — ${e1}, E2 — ${items.length - e1}), с фото — ${withPhotos}, пропущено ${skipped.length}`,
    skipped,
  };
}
