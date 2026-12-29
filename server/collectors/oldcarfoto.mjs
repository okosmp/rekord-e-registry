import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { CIS_COUNTRIES } from '../reference.mjs';
import { fetchBinary, pause } from './http.mjs';

/**
 * OldCarFoto.ru — фотогалерея старых и редких автомобилей, организованная по
 * государственным номерам и регионам. Для Opel Rekord E есть две модельные
 * страницы (E1 '77-82, mid=335 и E2 '82-86, mid=612), на которых перечислены
 * все машины с номерами, регионами, годами выпуска, номерами кузова и фото.
 *
 * Канал СНГ: берём только машины из стран СНГ (по странице региона).
 */

const BASE = 'https://oldcarfoto.ru';
const PHOTO_DIR = join(ROOT, 'public', 'images', 'oldcarfoto');
const CACHE_DIR = join(ROOT, 'data', 'cache', 'oldcarfoto');
const MODELS = [
  { mid: 335, series: 'E1', label: "Opel Rekord (E1) '77-82" },
  { mid: 612, series: 'E2', label: "Opel Rekord (E2) '82-86" },
];
const DELAY = Number(process.env.REKORD_OLDCAFOTO_DELAY || 1500);
const MAX_PHOTOS = 4;

export const OLDCARFOTO_SOURCE = {
  key: 'oldcarfoto',
  label: 'OldCarFoto.ru',
  site: 'https://oldcarfoto.ru',
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';

async function fetchPage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru' }, signal: controller.signal });
    const text = await res.text();
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function cachedPage(name, url) {
  const file = join(CACHE_DIR, name);
  if (existsSync(file)) {
    const html = await readFile(file, 'utf8');
    if (html.length > 1000) return html;
  }
  const html = await fetchPage(url);
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(file, html);
  await pause(300);
  return html;
}

function stripTags(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

const cityCountryCache = new Map();

async function cityCountry(cityId) {
  if (cityCountryCache.has(cityId)) return cityCountryCache.get(cityId);
  let country = null;
  try {
    const html = await cachedPage(`city-${cityId}.html`, `${BASE}/city/${cityId}/`);
    const text = stripTags(html).slice(0, 600);
    for (const c of CIS_COUNTRIES) {
      if (text.toLowerCase().includes(c.toLowerCase())) { country = c; break; }
    }
    if (!country) {
      // Не-СНГ страны — пропускаем.
      const nonCis = ['польша', 'болгария', 'германия', 'чехия', 'словакия', 'венгрия', 'австрия', 'швейцария', 'финляндия', 'нидерланды', 'франция', 'италия', 'испания', 'великобритания', 'сша', 'канада', 'австралия', 'япония', 'китай', 'индия', 'турция', 'израиль', 'египет', 'бразилия', 'куба', 'мексика', 'аргентина', 'юар', 'тунис', 'ливия', 'мавритания', 'доминиканская', 'новая зеландия', 'алжир', 'монголия', 'корея', 'иран', 'ирак', 'сирия', 'ливан', 'иордания', 'афганистан', 'пакистан', 'бангладеш', 'шри-ланка', 'вьетнам', 'таиланд', 'индонезия', 'малайзия', 'сингапур', 'филиппины', 'гонконг', 'тайвань', 'монако', 'люксембург', 'бельгия', 'нидерланды', 'дания', 'норвегия', 'швеция', 'португалия', 'греция', 'румыния', 'болгария', 'сербия', 'хорватия', 'словения', 'черногория', 'босния', 'македония', 'албания', 'косово'];
      const lower = text.toLowerCase();
      if (nonCis.some((w) => lower.includes(w))) country = null;
      else country = 'Россия';
    }
  } catch {
    country = 'Россия';
  }
  cityCountryCache.set(cityId, country);
  return country;
}

async function downloadPhoto(url, vehicleId, index) {
  await mkdir(PHOTO_DIR, { recursive: true });
  const filename = `${vehicleId}-${index}.jpg`;
  const local = join(PHOTO_DIR, filename);
  const publicPath = `/images/oldcarfoto/${filename}`;
  if (existsSync(local)) return publicPath;
  try {
    const buffer = await fetchBinary(url);
    if (!buffer.length || buffer.length > 5 * 1024 * 1024) return null;
    await writeFile(local, buffer);
    await pause(200);
    return publicPath;
  } catch {
    return null;
  }
}

function parseVehicle(html, vehicleId) {
  const text = stripTags(html);
  const regionMatch = html.match(/href="\/city\/(\d+)\/"[^>]*>([^<]+)</);
  const cityId = regionMatch ? regionMatch[1] : null;
  const region = regionMatch ? stripTags(regionMatch[2]) : null;
  const modelMatch = html.match(/Opel Rekord \((E[12])\)/i);
  const plateMatch = html.match(/Гос\.\s*№:<\/td>\s*<td[^>]*><b>([^<]+)</i) || html.match(/Гос\.?\s*№[^<]*<\/td>\s*<td[^>]*><b>([^<]+)</i);
  const yearMatch = html.match(/Год выпуска:<\/td>\s*<td[^>]*><b>(\d{4})/i);
  const vinMatch = html.match(/Зав\.\s*номер кузова:<\/td>\s*<td[^>]*><b>([^<]+)</i) || html.match(/номер кузова:<\/td>\s*<td[^>]*><b>([^<]+)</i);
  const titleMatch = html.match(/<title>([^<]+)</i);

  const photos = [];
  const seen = new Set();
  for (const m of html.matchAll(/href="\/photo\/(\d+)\/"[^>]*>\s*<img[^>]+src="([^"]+)"/g)) {
    const photoId = m[1];
    const src = m[2];
    if (seen.has(photoId)) continue;
    seen.add(photoId);
    // строим URL полного фото: убираем _s перед расширением
    const full = src.replace(/_s(\.\w+)$/, '$1');
    const url = full.startsWith('http') ? full : `${BASE}${full.startsWith('/') ? '' : '/'}${full}`;
    photos.push({ photoId, url });
  }
  // fallback: если регекс не сработал, ищем img src с _s
  if (!photos.length) {
    for (const m of html.matchAll(/src="(\/photo\/[^"]+_s\.\w+)"/g)) {
      const src = m[1];
      const full = src.replace(/_s(\.\w+)$/, '$1');
      photos.push({ photoId: src, url: `${BASE}${full}` });
    }
  }

  return {
    vehicleId,
    cityId,
    region,
    series: modelMatch ? modelMatch[1] : null,
    plate: plateMatch ? stripTags(plateMatch[1]) : null,
    year: yearMatch ? Number(yearMatch[1]) : null,
    vin: vinMatch ? stripTags(vinMatch[1]) : null,
    title: titleMatch ? stripTags(titleMatch[1]) : null,
    photos: photos.slice(0, MAX_PHOTOS),
  };
}

export async function collectOldcarfoto({ onProgress } = {}) {
  const items = [];
  const skipped = [];
  const seenVehicles = new Set();

  for (const model of MODELS) {
    onProgress?.(`OldCarFoto: загрузка списка ${model.label}…`);
    let html;
    try {
      html = await cachedPage(`list-mid-${model.mid}.html`, `${BASE}/list.php?mid=${model.mid}`);
    } catch (err) {
      onProgress?.(`OldCarFoto: список ${model.label} не загрузился — ${err.message}`);
      continue;
    }
    const vehicleIds = [];
    for (const m of html.matchAll(/href="\/vehicle\/(\d+)\//g)) {
      if (!vehicleIds.includes(m[1])) vehicleIds.push(m[1]);
    }
    onProgress?.(`OldCarFoto: ${model.label} — ${vehicleIds.length} машин`);

    for (const vid of vehicleIds) {
      if (seenVehicles.has(vid)) continue;
      seenVehicles.add(vid);
      let vhtml;
      try {
        vhtml = await cachedPage(`vehicle-${vid}.html`, `${BASE}/vehicle/${vid}/`);
      } catch (err) {
        onProgress?.(`OldCarFoto: машина ${vid} — ${err.message}`);
        continue;
      }
      const v = parseVehicle(vhtml, vid);
      if (!v.year || v.year < 1977 || v.year > 1986) {
        skipped.push(`${vid}: год ${v.year || '—'}`);
        continue;
      }
      const series = v.series || model.series;
      if (series !== 'E1' && series !== 'E2') {
        skipped.push(`${vid}: не E1/E2`);
        continue;
      }

      // Страна по региону — только СНГ.
      const country = v.cityId ? await cityCountry(v.cityId) : 'Россия';
      if (!country || !CIS_COUNTRIES.includes(country)) {
        skipped.push(`${vid}: страна ${country || '—'} не СНГ`);
        continue;
      }

      // Скачиваем фото.
      const photos = [];
      for (const [i, p] of v.photos.entries()) {
        try {
          const local = await downloadPhoto(p.url, vid, i);
          if (local) photos.push({ url: local, year: null, caption: 'фото OldCarFoto.ru', kind: 'listing' });
          await pause(200);
        } catch (err) {
          onProgress?.(`OldCarFoto: фото ${vid} не скачалось — ${err.message}`);
        }
      }

      const regionLabel = v.region || '';
      items.push({
        source: OLDCARFOTO_SOURCE.key,
        source_id: String(vid),
        source_url: `${BASE}/vehicle/${vid}/`,
        series,
        year: v.year,
        body: 'sedan4',
        doors: 4,
        engine_label: null,
        engine_code: null,
        displacement: null,
        power: null,
        fuel: 'petrol',
        transmission: null,
        drivetrain: 'RWD',
        color_name: null,
        color_hex: null,
        country,
        city: regionLabel,
        price: null,
        currency: null,
        mileage: null,
        status: 'unknown',
        vin: v.vin || null,
        plate: v.plate || null,
        owner: null,
        notes: `OldCarFoto.ru: ${v.title || 'Opel Rekord'}. Регион: ${regionLabel}. Гос. №: ${v.plate || '—'}. Номер кузова: ${v.vin || '—'}.`,
        features: [],
        photos,
        demo: false,
      });
      await pause(DELAY);
    }
  }

  const e1 = items.filter((i) => i.series === 'E1').length;
  return {
    items,
    detail: `OldCarFoto.ru: ${items.length} машин из СНГ (E1 — ${e1}, E2 — ${items.length - e1}), пропущено ${skipped.length}`,
    skipped,
  };
}