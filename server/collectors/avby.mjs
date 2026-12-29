import { pause } from './http.mjs';

/**
 * av.by (Автомалиновка, Беларусь) — крупнейшая площадка объявлений страны.
 * Сайт закрыт WAF SafeLine: прямой запрос получает 468, облачный браузер после
 * проверки — 423, официальный API (pro-api.av.by) платный. Поэтому берём
 * архивные копии страницы модели `cars.av.by/opel/rekord` из Wayback Machine:
 * в них сохранены карточки объявлений с годом, двигателем, кузовом, пробегом,
 * ценой, городом и фото. Записи помечаются как архивные наблюдения.
 *
 * Разметка менялась: 2019 и 2021 годы — старые классы (listing-item-desc,
 * listing-item-price), 2024–2025 — новый (listing-item__params, __price).
 * Парсер понимает оба варианта.
 */

const LIST_URL = 'https://cars.av.by/opel/rekord';
const CDX_URL =
  'http://web.archive.org/cdx/search/cdx?url=cars.av.by/opel/rekord' +
  '&output=json&filter=statuscode:200&collapse=timestamp:6&fl=timestamp&limit=200';

// Если CDX недоступен — используем известные снимки страницы модели.
const FALLBACK_SNAPSHOTS = ['20191019131233', '20210416204142', '20240108154338', '20251016105444'];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36';

export const AVBY_SOURCE = {
  key: 'avby',
  label: 'av.by (архив Wayback)',
  site: 'https://cars.av.by',
};

async function getText(url, { tries = 3, timeout = 60000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'ru,en;q=0.9' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastError = err;
      if (attempt < tries) await pause(1500 * attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

/** Снимки страницы модели, по возрастанию времени. */
export async function snapshotList() {
  try {
    const raw = await getText(CDX_URL, { tries: 2, timeout: 45000 });
    const rows = JSON.parse(raw);
    const stamps = rows.slice(1).map((row) => row[0]).filter(Boolean);
    if (stamps.length) return stamps.sort();
  } catch { /* уходим в запасной список */ }
  return [...FALLBACK_SNAPSHOTS];
}

function decode(s) {
  return String(s || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»');
}

function stripTags(s) {
  return decode(String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

const digits = (s) => Number(String(s || '').replace(/[^\d]/g, '')) || null;

const snapshotDate = (ts) => `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`;

function seriesOf(title, year) {
  const m = String(title).match(/Rekord\s+E\s*[·.]?\s*(I{1,2})\b/i) || String(title).match(/Rekord\s+E([12])\b/i);
  if (m) return `E${m[1].toUpperCase() === 'II' ? '2' : '1'}`;
  return year <= 1982 ? 'E1' : 'E2';
}

function bodyOf(text) {
  if (/купе|coupe/i.test(text)) return null; // у Rekord E кузова-купе не было
  if (/универсал|caravan/i.test(text)) return 'caravan5';
  return 'sedan4';
}

/** Разбор одной карточки (общая логика для старой и новой разметки). */
function parseCard(block, ts) {
  const idMatch = block.match(/\/opel\/rekord\/(\d+)/);
  if (!idMatch) return null;
  const id = idMatch[1];

  const altMatch = block.match(/alt="(Opel Rekord[^"]*)"/);
  const titleMatch = block.match(/<span class="link-text">([\s\S]*?)<\/span>/) || block.match(/listing-item-title[\s\S]{0,200}?<a[^>]*>([\s\S]*?)<\/a>/);
  const title = stripTags(altMatch?.[1] || titleMatch?.[1] || 'Opel Rekord');

  // Текст параметров: «1984, механика, 1.8 л., бензин, седан, 300000 км»
  const paramsMatch =
    block.match(/listing-item__params">([\s\S]*?)<\/div>\s*<div class="listing-item__prices"/) ||
    block.match(/listing-item-desc">([\s\S]*?)<\/div>/);
  const params = stripTags(paramsMatch?.[1] || stripTags(block));

  const year = Number((params.match(/(19\d{2})\s*(?:г\.|,|\s|$)/) || title.match(/(19\d{2})\s*(?:г\.|,|\s|$)/) || [])[1]) || null;
  if (!year || year < 1977 || year > 1986) return null;

  const body = bodyOf(params);
  if (!body) return null;

  const engineMatch = params.match(/(\d{1,2}[.,]\d)\s*л/);
  const displacement = engineMatch ? Math.round(Number(engineMatch[1].replace(',', '.')) * 1000) : null;
  const fuel = /дизел/i.test(params) ? 'diesel' : /бензин/i.test(params) ? 'petrol' : null;
  const automatic = /автомат/i.test(params);
  const mileage = digits((params.match(/([\d\s ]{1,9}?)\s*км/) || [])[1]);

  const priceMatch =
    block.match(/listing-item__price(?:-primary)?">([^<]+)/) ||
    block.match(/listing-item-price[\s\S]{0,400}?<strong>([^<]+)<\/strong>/);
  const price = priceMatch ? digits(priceMatch[1]) : null;

  const usdMatch =
    block.match(/listing-item__price(?:-secondary|usd)">([^<]+)/) ||
    block.match(/listing-item-price[\s\S]{0,400}?<small>([\d\s ]+)<\/small>/);
  const priceUsd = usdMatch ? digits(usdMatch[1]) : null;

  const city = stripTags(
    (block.match(/listing-item__(?:location)">([\s\S]*?)<\/div>/) ||
      block.match(/listing-item-location">([\s\S]*?)<\/p>/) ||
      [])[1],
  );
  const message = stripTags(
    (block.match(/listing-item__(?:message)">([\s\S]*?)<\/div>\s*<div class="listing-item__(?:info)"/) ||
      block.match(/listing-item-message-in">([\s\S]*?)<\/div>/) ||
      [])[1],
  );
  const colorMatch = message.match(/Цвет\s+([^,.]+)/i);

  const photoMatch =
    block.match(/data-src="(https:\/\/(?:avcdn\.av|static\d?\.av)\.by\/[^"]+\.(?:jpe?g|png))"/i) ||
    block.match(/<img[^>]+src="(https:\/\/(?:avcdn\.av|static\d?\.av)\.by\/[^"]+\.(?:jpe?g|png))"/i);
  const photo = photoMatch && !/noimage/i.test(photoMatch[1]) ? photoMatch[1] : null;

  const archivedPhoto = photo ? `https://web.archive.org/web/${ts}im_/${photo}` : null;
  const notes = [
    `av.by, архивная копия ${snapshotDate(ts)}: ${title}, ${params}`,
    message ? `объявление: ${message}` : null,
    priceUsd ? `цена на момент объявления ≈ ${priceUsd} $` : null,
  ].filter(Boolean).join('. ');

  return {
    source: AVBY_SOURCE.key,
    source_id: id,
    source_url: `${LIST_URL}/${id}`,
    series: seriesOf(title, year),
    year,
    body,
    doors: body === 'caravan5' ? 5 : 4,
    engine_label: displacement ? `${(displacement / 1000).toFixed(1)}${fuel === 'diesel' ? ' D' : ''}` : null,
    displacement,
    fuel,
    transmission: automatic ? '3AT' : null,
    drivetrain: 'RWD',
    color_name: colorMatch ? colorMatch[1].trim() : null,
    color_hex: null,
    country: 'Беларусь',
    city: city || null,
    price,
    currency: price ? 'BYN' : null,
    mileage,
    status: 'unknown',
    notes,
    features: [],
    photos: archivedPhoto ? [{ url: archivedPhoto, caption: `av.by, ${snapshotDate(ts)}`, kind: 'listing' }] : [],
    demo: false,
    _snapshot: ts,
  };
}

/** Есть ли снимок объявления в архиве: иначе карточка останется без фото. */
async function archivedPhotoExists(url) {
  for (const method of ['HEAD', 'GET']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(url, { method, redirect: 'follow', signal: controller.signal });
      if (res.ok) {
        res.body?.cancel?.();
        return true;
      }
      if (method === 'GET') return false;
    } catch {
      if (method === 'GET') return false;
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

/** Все карточки Rekord E со страницы снимка. */
export function parseListingPage(html, ts) {
  const blocks = html.split(/<div class="listing-item\s*">/).slice(1);
  const items = [];
  for (const block of blocks) {
    const item = parseCard(block, ts);
    if (item) items.push(item);
  }
  return items;
}

/**
 * Сбор по всем снимкам страницы модели. Возвращает уникальные объявления:
 * при повторе в нескольких снимках остаётся более поздняя версия карточки.
 */
export async function collectAvbyArchive({ maxSnapshots = 12, onProgress } = {}) {
  const snapshots = await snapshotList();
  const chosen = snapshots.slice(-maxSnapshots);
  const byId = new Map();
  const logs = [];

  for (const ts of chosen) {
    onProgress?.(`av.by: снимок ${snapshotDate(ts)}…`);
    let html;
    try {
      html = await getText(`https://web.archive.org/web/${ts}id_/${LIST_URL}`);
    } catch (err) {
      logs.push(`снимок ${ts}: ${err.message}`);
      continue;
    }
    const items = parseListingPage(html, ts);
    logs.push(`снимок ${snapshotDate(ts)}: ${items.length} объявлений Rekord E`);
    for (const item of items) byId.set(item.source_id, item);
    await pause(800);
  }

  const items = [...byId.values()];

  // Архив хранит далеко не все картинки: битые ссылки в карточку не кладём.
  for (const item of items) {
    if (!item.photos.length) continue;
    const alive = await archivedPhotoExists(item.photos[0].url);
    if (!alive) item.photos = [];
    await pause(300);
  }
  return {
    items,
    snapshots: chosen,
    detail: `av.by (Wayback): ${items.length} объявлений из ${chosen.length} снимков`,
    logs,
  };
}
