import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { fetchBinary, fetchJson, pause } from './http.mjs';

/**
 * Kufar (Беларусь) — публичный поиск объявлений, который отдаёт JSON без ключа
 * и без обхода защиты. Берём только категорию «Легковые авто» и только Opel
 * Rekord E по годам 1977–1986, по одному запросу на поисковую фразу.
 *
 * Это канал «страны СНГ»: в России, Казахстане и на Украине открытого реестра
 * машин нет, поэтому машины из СНГ приходят из объявлений и из ручного импорта.
 */

const SEARCH = 'https://api.kufar.by/search-api/v1/search/rendered-paginated';
const PHOTO_DIR = join(ROOT, 'public', 'images', 'kufar');
const CAR_CATEGORY = '2010';
const QUERIES = ['opel rekord', 'опель рекорд', 'рекорд'];
const PAGE_SIZE = 50;
const MAX_PHOTOS = 2;

export const KUFAR_SOURCE = {
  key: 'kufar',
  label: 'Kufar — объявления (Беларусь)',
  site: 'https://auto.kufar.by',
};

/** Кузов объявления → кузов реестра. Купе и хэтчбеки в схеме нет — пропускаем. */
const BODIES = {
  седан: 'sedan4',
  универсал: 'caravan5',
};

const COLORS = {
  'белый': ['Weiß', '#e8e6e0'],
  'черный': ['Schwarz', '#1d1e20'],
  'чёрный': ['Schwarz', '#1d1e20'],
  'серый / серебристый': ['Silbermetallic', '#b9bcc0'],
  'красный / оранжевый': ['Kardinalrot', '#8f2f2a'],
  'бордовый': ['Kardinalrot', '#8f2f2a'],
  'синий': ['Saphirblau', '#2c4a70'],
  'зеленый': ['Smaragdgrün', '#2f5a45'],
  'зелёный': ['Smaragdgrün', '#2f5a45'],
  'коричневый': ['Braun', '#6b4a2f'],
  'бежевый': ['Saharabeige', '#cdbb9a'],
  'желтый': ['Hellgelb', '#e3d18a'],
  'жёлтый': ['Hellgelb', '#e3d18a'],
  'оранжевый': ['Orange', '#d1662a'],
};

const paramsOf = (ad) =>
  (ad.ad_parameters || []).reduce((acc, p) => {
    acc[p.p] = { value: p.v, label: p.vl };
    return acc;
  }, {});

const litres = (label) => {
  const m = String(label || '').match(/(\d+[.,]\d)/);
  return m ? Number(m[1].replace(',', '.')) : null;
};

const photoUrl = (path) => `https://rms.kufar.by/v1/gallery/${path}`;

async function downloadPhoto(path, adId, index) {
  await mkdir(PHOTO_DIR, { recursive: true });
  const filename = `${adId}-${index}.jpg`;
  const localPath = join(PHOTO_DIR, filename);
  const buffer = await fetchBinary(photoUrl(path));
  if (buffer.length > 4 * 1024 * 1024) return null;
  await writeFile(localPath, buffer);
  return `/images/kufar/${filename}`;
}

/**
 * Разбирает объявление Kufar в запись реестра.
 * @returns {{record: object|null, reason?: string}}
 */
export function parseAd(ad) {
  const p = paramsOf(ad);
  const year = Number(p.regdate?.value);
  if (!Number.isInteger(year) || year < 1977 || year > 1986) {
    return { record: null, reason: `год ${p.regdate?.label || '—'} вне 1977–1986` };
  }
  const body = BODIES[String(p.cars_type?.label || '').toLowerCase().trim()];
  if (!body) {
    return { record: null, reason: `кузов «${p.cars_type?.label || '—'}» не в схеме реестра` };
  }
  const displacement = litres(p.cars_capacity?.label);
  if (displacement && (displacement < 1.5 || displacement > 2.4)) {
    return { record: null, reason: `объём ${p.cars_capacity.label} не похож на Rekord E` };
  }

  const diesel = /дизел/i.test(p.cars_engine?.label || '');
  const fuel = diesel ? 'diesel' : 'petrol';
  const color = COLORS[String(p.cars_color?.label || '').toLowerCase().trim()] || [null, null];
  const price = Number(ad.price_byn) || null;
  const mileage = Number(p.mileage?.value) || null;
  const gearbox = p.cars_gearbox?.label || null;
  const automatic = /автомат/i.test(gearbox || '');
  const region = p.region?.label || null;
  const city = p.area?.label || null;
  const uncertainYear = /ранее|старше/i.test(p.regdate?.label || '');

  const notes = [
    `Kufar (Беларусь): ${ad.subject || 'Opel Rekord'}.`,
    uncertainYear ? `год указан как «${p.regdate.label}».` : null,
    gearbox ? `КПП: ${gearbox.toLowerCase()}.` : null,
    region ? [region, city].filter(Boolean).join(', ') + '.' : null,
    mileage ? `пробег ${mileage} км.` : null,
  ].filter(Boolean).join(' ');

  return {
    record: {
      source: 'kufar',
      source_id: String(ad.ad_id),
      source_url: ad.ad_link,
      series: year <= 1982 ? 'E1' : 'E2',
      year,
      body: body === 'caravan5' ? 'caravan5' : 'sedan4',
      doors: body === 'caravan5' ? 5 : 4,
      engine_label: displacement ? `${displacement.toFixed(1)}${diesel ? ' D' : ''}` : null,
      engine_code: null,
      displacement: displacement ? Math.round(displacement * 1000) : null,
      power: null,
      fuel,
      transmission: automatic ? '3AT' : null,
      drivetrain: 'RWD',
      color_name: color[0],
      color_hex: color[1],
      country: 'Беларусь',
      city,
      price,
      currency: price ? 'BYN' : null,
      mileage,
      status: 'for_sale',
      vin: null,
      owner: null,
      notes,
      features: [],
      photos: [],
      demo: false,
    },
  };
}

export async function collectKufar({ onProgress } = {}) {
  const seen = new Map();
  const skipped = [];

  for (const query of QUERIES) {
    const url =
      `${SEARCH}?cat=${CAR_CATEGORY}&size=${PAGE_SIZE}` +
      `&query=${encodeURIComponent(query)}`;
    let data;
    try {
      data = await fetchJson(url, { cacheMinutes: 30, timeout: 30000 });
    } catch (err) {
      onProgress?.(`Kufar: запрос «${query}» не удался — ${err.message}`);
      continue;
    }
    for (const ad of data?.ads || []) {
      if (seen.has(ad.ad_id)) continue;
      seen.set(ad.ad_id, ad);
    }
    await pause(700);
  }

  const items = [];
  for (const ad of seen.values()) {
    const { record, reason } = parseAd(ad);
    if (!record) {
      if (/рекорд|rekord/i.test(ad.subject || '')) skipped.push(`${ad.subject}: ${reason}`);
      continue;
    }
    const photos = [];
    for (const [index, image] of (ad.images || []).slice(0, MAX_PHOTOS).entries()) {
      try {
        const local = await downloadPhoto(image.path, ad.ad_id, index);
        if (local) photos.push({ url: local, year: null, caption: 'фото объявления', kind: 'listing' });
        await pause(300);
      } catch (err) {
        onProgress?.(`Kufar: фото ${ad.ad_id} не скачалось — ${err.message}`);
      }
    }
    items.push({ ...record, photos });
  }

  const e1 = items.filter((i) => i.series === 'E1').length;
  return {
    items,
    detail:
      `Kufar (BY): ${items.length} машин в продаже (E1 — ${e1}, E2 — ${items.length - e1}), ` +
      `просмотрено объявлений ${seen.size}, пропущено ${skipped.length}`,
    skipped,
  };
}
