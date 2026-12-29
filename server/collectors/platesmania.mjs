// PlatesMania.com (он же avto-nomer.ru — оба домена ведут на один сайт).
//
// Сайт за Cloudflare: серверные запросы с этого хоста получают 403 (error 1005,
// блокировка ASN), а страницы фото закрыты проверкой браузера. Рабочий канал —
// облачный браузер: он открывает раздел «Автокаталог» (Opel → Rekord → поколение)
// и выгружает карточки фото в JSON. Этот модуль принимает такой дамп и превращает
// его в записи реестра; сеть ему не нужна.
//
// Формат карточки (одно фото):
//   { page: '/ru/nomer33217593', country: 'Russia', plate: 'р 261 он 55',
//     desc: 'Омск, август 2026 1984г.в.', img: '', gen: '5th gen Sedan (E2), facelift, 1982–1986',
//     author: 'Egor55rus', date: '2026-08-07T10:14:44+03:00' }

import { normalizePlate } from '../plate.mjs';
import { applyRecord } from '../store.mjs';

export const SITE = 'https://platesmania.com';

// Разделы каталога Opel Rekord, которые относятся к четвёртому поколению (E1/E2).
export const GALLERIES = [
  { modgen: 3050, series: 'E2', body: 'sedan4', doors: 4, yearFrom: 1982, yearTo: 1986, label: 'Rekord E2, седан' },
  { modgen: 14161, series: 'E2', body: 'caravan5', doors: 5, yearFrom: 1982, yearTo: 1986, label: 'Rekord E2, Caravan' },
  { modgen: 14158, series: 'E1', body: 'sedan4', doors: 4, yearFrom: 1977, yearTo: 1982, label: 'Rekord E1, седан 4-дв' },
  { modgen: 3049, series: 'E1', body: 'sedan2', doors: 2, yearFrom: 1977, yearTo: 1982, label: 'Rekord E1, седан 2-дв' },
  { modgen: 14159, series: 'E1', body: 'caravan3', doors: 3, yearFrom: 1977, yearTo: 1982, label: 'Rekord E1, Caravan 3-дв' },
  { modgen: 14160, series: 'E1', body: 'caravan5', doors: 5, yearFrom: 1977, yearTo: 1982, label: 'Rekord E1, Caravan 5-дв' },
];

const COUNTRY_RU = { Russia: 'Россия', Belarus: 'Беларусь', Ukraine: 'Украина', Kazakhstan: 'Казахстан', USSR: 'СССР' };
const CIS_HINTS = {
  ru: 'Россия', by: 'Беларусь', ua: 'Украина', kz: 'Казахстан',
  uz: 'Узбекистан', am: 'Армения', az: 'Азербайджан', kg: 'Киргизия',
  md: 'Молдова', tj: 'Таджикистан', ge: 'Грузия', su: 'СССР',
};

// Поколение из подписи каталога: «5th gen Sedan (E2), facelift, 1982–1986».
export function parseGeneration(gen) {
  const text = String(gen || '');
  const series = (text.match(/\((E[12])\)/i) || [])[1]?.toUpperCase() || '';
  if (!series) return null;
  let body = '';
  if (/caravan/i.test(text)) body = /3-door/i.test(text) ? 'caravan3' : 'caravan5';
  else if (/sedan/i.test(text)) body = /2-door/i.test(text) ? 'sedan2' : 'sedan4';
  if (!body) return null;
  const years = text.match(/(19\d{2})\s*[–-]\s*(19\d{2})/);
  const doors = { sedan2: 2, sedan4: 4, caravan3: 3, caravan5: 5 }[body];
  return {
    series,
    body,
    doors,
    yearFrom: years ? Number(years[1]) : series === 'E1' ? 1977 : 1982,
    yearTo: years ? Number(years[2]) : series === 'E1' ? 1982 : 1986,
  };
}

const pageId = (row) => (String(row.page || '').match(/nomer(\d+)/) || [])[1] || '';
const pageCountry = (row) => (String(row.page || '').split('/')[1] || '').toLowerCase();

// Файл фото лежит в папке даты загрузки: /261204/m/<id>.jpg. Дату берём из карточки.
// Для старых фото (до ~2020) путь другой, поэтому точный адрес берём из карты
// `platesmania-images.json` (page → src), снятой с самих страниц в браузере.
export function photoUrl(row, imageMap = null) {
  const id = pageId(row);
  if (!id) return '';
  const known = imageMap && imageMap[row.page];
  if (known) return known.replace(/\/(s|l)\//, '/m/');
  const src = row.img && /^https?:\/\//.test(row.img) && !/profile-flags/.test(row.img) ? row.img : '';
  if (src) return src.replace(/\/(s|m|l)\//, '/m/');
  const d = new Date(row.date || '');
  if (Number.isNaN(d.getTime())) return '';
  const ymd = String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
  return `https://img03.platesmania.com/${ymd}/m/${id}.jpg`;
}

function explicitYear(desc) {
  const m = String(desc || '').match(/\b(19(?:7[7-9]|8[0-6]))\b/);
  return m ? Number(m[1]) : null;
}

function cleanText(value, max = 300) {
  return String(value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const plateKey = (row) => normalizePlate(row.plate) || '';

/**
 * Схлопывает фотографии в записи: одна машина = один госномер в рамках поколения.
 * Фото одной машины становятся галереей с годом съёмки.
 */
export function rowsToRecords(rows, imageMap = null) {
  const groups = new Map();
  let skipped = 0;
  for (const row of rows) {
    const plate = plateKey(row);
    const gen = parseGeneration(row.gen);
    if (!plate || !gen || !pageId(row)) { skipped += 1; continue; }
    const key = `${plate}|${gen.series}`;
    if (!groups.has(key)) {
      groups.set(key, { plate, gen, rows: [] });
    }
    groups.get(key).rows.push(row);
  }

  const records = [];
  for (const { plate, gen, rows: photos } of groups.values()) {
    const sorted = [...photos].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const descs = sorted.map((r) => cleanText(r.desc)).filter(Boolean);
    const year = sorted.map((r) => explicitYear(r.desc)).find(Boolean) || null;
    const countryHint = CIS_HINTS[pageCountry(sorted[0])] || '';
    const country = COUNTRY_RU[sorted[0].country] || countryHint || null;
    const notes = [
      `PlatesMania.com: поколение ${gen.series} (${gen.yearFrom}–${gen.yearTo}).`,
      year ? '' : 'Год выпуска на сайте не указан — в карточке только поколение.',
      descs.length ? `Описания фото: ${[...new Set(descs)].slice(0, 3).join(' | ')}` : '',
    ].filter(Boolean).join(' ');

    records.push({
      series: gen.series,
      year: year || gen.yearFrom,
      body: gen.body,
      doors: gen.doors,
      country,
      city: null,
      status: 'unknown',
      plate,
      source: 'platesmania',
      source_id: `${plate}-${gen.series}`,
      source_url: SITE + sorted[0].page,
      notes,
      features: year ? ['год выпуска указан на фото'] : ['год выпуска не указан'],
      photos: sorted.map((r) => ({
        url: photoUrl(r, imageMap),
        year: Number(String(r.date).slice(0, 4)) || null,
        caption: `PlatesMania.com${r.desc ? ' · ' + cleanText(r.desc, 160) : ''}`,
        kind: 'spotting',
      })).filter((p) => p.url),
      _yearKnown: Boolean(year),
    });
  }
  return { records, skipped };
}

/** Импорт дампа карточек в реестр. Возвращает сводку по добавленным и обновлённым. */
export function importPlatesmaniaRows(rows, opts = {}) {
  const { dryRun = false, imageMap = null } = opts;
  const { records, skipped } = rowsToRecords(rows, imageMap);
  const report = {
    photos: rows.length,
    cars: records.length,
    skipped,
    created: 0,
    updated: 0,
    unchanged: 0,
    errors: 0,
    photos_added: 0,
    year_known: records.filter((r) => r._yearKnown).length,
    year_from_generation: records.filter((r) => !r._yearKnown).length,
    by_country: {},
    by_series: {},
    log: [],
  };

  for (const record of records) {
    const { _yearKnown, ...clean } = record;
    try {
      const result = applyRecord(clean, { dryRun, note: 'PlatesMania.com' });
      if (result.action === 'created') report.created += 1;
      else if (result.action === 'updated') {
        report.updated += 1;
        report.photos_added += (result.changes || []).filter((c) => c === 'фото').length;
      } else report.unchanged += 1;
      const country = clean.country || '—';
      report.by_country[country] = (report.by_country[country] || 0) + 1;
      report.by_series[clean.series] = (report.by_series[clean.series] || 0) + 1;
    } catch (err) {
      report.errors += 1;
      report.log.push(`✕ ${clean.plate}: ${err.message}`);
    }
  }
  report.log.unshift(
    `PlatesMania: ${report.photos} фото → ${report.cars} машин (${report.created} новых, ${report.updated} обновлено, ` +
    `${report.unchanged} без изменений, ${report.skipped} пропущено, ошибок ${report.errors})`,
  );
  return report;
}

export default { SITE, GALLERIES, parseGeneration, rowsToRecords, importPlatesmaniaRows, photoUrl };
