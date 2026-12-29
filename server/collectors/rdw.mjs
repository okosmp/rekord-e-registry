import { fetchJson } from './http.mjs';
import { ENGINES } from '../reference.mjs';

/**
 * RDW Open Data — открытый реестр транспортных средств Нидерландов.
 * Датасет «Gekentekende voertuigen» отдаётся по Socrata API без ключа и без
 * скрейпинга: это официальные открытые данные (CC0). Для каждой машины есть
 * дата первой регистрации, кузов, число дверей, цвет, объём и число цилиндров.
 *
 * Ограничение: это только Нидерланды и только то, что стоит на учёте; пробега,
 * цены и фотографий в датасете нет.
 */

const DATASET = 'https://opendata.rdw.nl/resource/m9d7-ebf2.json';
const PAGE = 500;

export const RDW_SOURCE = {
  key: 'rdw',
  label: 'RDW Open Data (Нидерланды)',
  site: 'https://opendata.rdw.nl',
};

/** Кузовные цвета голландской регистрации → палитра эпохи. */
const COLORS = {
  BLAUW: ['Saphirblau', '#2c4a70'],
  GROEN: ['Smaragdgrün', '#2f5a45'],
  GRIJS: ['Anthrazitgrau', '#4a4c50'],
  BRUIN: ['Champagner', '#c4b391'],
  ROOD: ['Kardinalrot', '#8f2f2a'],
  BEIGE: ['Saharabeige', '#cdbb9a'],
  CREME: ['Saharabeige', '#cdbb9a'],
  WIT: ['Weiß', '#e8e6e0'],
  GEEL: ['Hellgelb', '#e3d18a'],
  ORANJE: ['Orange', '#d1662a'],
  ZWART: ['Schwarz', '#1d1e20'],
};

const powerOf = (code) => ENGINES.find((e) => e.code === code)?.ps ?? null;

/** Токен объёма из торгового обозначения: 1700 / 1.7 / 17 → 1.7. */
function displacementFromName(name) {
  const tokens = String(name || '').toUpperCase().match(/\d+(?:[.,]\d+)?/g) || [];
  for (const token of tokens) {
    const t = token.replace(',', '.');
    if (/^[12]\d{3}$/.test(t)) {
      const litres = Number(t) / 1000;
      if (litres >= 1.2 && litres <= 2.5) return litres;
    }
    if (/^[12]\.\d$/.test(t)) {
      const litres = Number(t);
      if (litres >= 1.2 && litres <= 2.5) return litres;
    }
    if (/^1[5-9]$/.test(t)) return Number(t) / 10;
    if (/^2[0-3]$/.test(t)) return Number(t) / 10;
  }
  return null;
}

function suffixFromName(name) {
  const n = String(name || '').toUpperCase();
  if (/\bT\.?D\.?\b/.test(n)) return 'TD';
  if (/\bD\b|DIESEL/.test(n)) return 'D';
  if (/\bE\b|2\.2\s*I\b|\bI\b|INJECTION/.test(n)) return 'E';
  if (/\bS\b/.test(n)) return 'S';
  return 'N';
}

/**
 * Разбор торгового обозначения RDW («REKORD 2.0S AUTOMATIC», «REKORD 19 N»)
 * в код двигателя из справочника реестра.
 */
export function parseEngine(name) {
  const litres = displacementFromName(name);
  if (!litres) return null;
  const suffix = suffixFromName(name);
  const key = Math.round(litres * 10); // 17, 18, 19, 20, 21, 22, 23
  const map = {
    '17N': '17N', '17S': '17S',
    '18N': '18N', '18S': '18S', '18E': '18S',
    '19N': '19N', '19S': '19S', '19E': '19S',
    '20N': '20N', '20S': '20S', '20E': '20E',
    '21D': '21D',
    '22E': '22E', '22N': '22E', '22S': '22E',
    '23D': '23D', '23TD': '23TD',
  };
  const code = map[`${key}${suffix}`] || null;
  const cc = code ? ENGINES.find((e) => e.code === code)?.cc ?? Math.round(litres * 1000) : Math.round(litres * 1000);
  const label = `${litres.toFixed(1)}${suffix === 'N' ? ' N' : ` ${suffix === 'TD' ? 'TD' : suffix}`}`;
  const fuel = suffix === 'D' || suffix === 'TD' ? 'diesel' : 'petrol';
  return {
    engine_code: code,
    engine_label: label,
    displacement: cc,
    power: code ? powerOf(code) : null,
    fuel,
  };
}

function bodyOf(row) {
  const name = String(row.handelsbenaming || '').toUpperCase();
  const layout = String(row.inrichting || '').toLowerCase();
  const doors = Number(row.aantal_deuren) || null;
  if (layout === 'coupe' || /COUPE|SPRINT|CABRIOLET/.test(name)) return null;
  if (layout === 'gesloten opbouw') return null; // фургон без остекления — не легковой кузов
  if (layout === 'stationwagen' || /CARAVAN/.test(name)) {
    return doors !== null && doors <= 3 ? 'caravan3' : 'caravan5';
  }
  return doors === 2 ? 'sedan2' : 'sedan4';
}

/** Отсеиваем машины других поколений, попавшие в выборку по дате. */
function looksLikeRekordE(row) {
  const name = String(row.handelsbenaming || '').toUpperCase();
  if (/COUPE|SPRINT|CABRIOLET|VOUWDAK|OLYMPIA|KADETT/.test(name)) return false;
  if (/\b(A|B|C|D|P1|PI)\b/.test(name.replace(/REKORD/g, ''))) return false;
  if (/\b(1200|1500|1700\s*A)\b/.test(name)) return false;
  return true;
}

const isoDate = (value) => {
  const s = String(value || '');
  if (!/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
};

const plate = (value) => {
  const raw = String(value || '').toUpperCase();
  if (raw.length !== 6) return raw;
  return `${raw.slice(0, 2)}-${raw.slice(2, 4)}-${raw.slice(4)}`;
};

function toRecord(row) {
  const date = isoDate(row.datum_eerste_toelating);
  if (!date) return null;
  const year = Number(date.slice(0, 4));
  if (year < 1977 || year > 1986) return null;
  const body = bodyOf(row);
  if (!body) return null;
  const engine = parseEngine(row.handelsbenaming);
  const color = COLORS[String(row.eerste_kleur || '').toUpperCase()] || [null, null];
  const doors = Number(row.aantal_deuren) || null;
  const kg = Number(row.massa_ledig_voertuig) || null;
  const automatic = /AUTOMAAT|AUTOMATIC/i.test(String(row.handelsbenaming || ''));
  const series = date <= '1982-08-31' ? 'E1' : 'E2';

  const notes = [
    `RDW open data: ${String(row.handelsbenaming || '').trim()}`,
    `первая регистрация ${date}`,
    doors ? `${doors} дв.` : null,
    kg ? `снаряжённая масса ${kg} кг` : null,
    `kenteken ${plate(row.kenteken)}`,
  ].filter(Boolean).join(', ') + '.';

  return {
    source: 'rdw',
    source_id: row.kenteken,
    source_url: `${DATASET}?kenteken=${encodeURIComponent(row.kenteken)}`,
    series,
    year,
    body,
    doors,
    engine_code: engine?.engine_code ?? null,
    engine_label: engine?.engine_label ?? (row.cilinderinhoud ? `${(Number(row.cilinderinhoud) / 1000).toFixed(1)}` : null),
    displacement: engine?.displacement ?? (Number(row.cilinderinhoud) || null),
    power: engine?.power ?? null,
    fuel: engine?.fuel ?? null,
    transmission: automatic ? '3AT' : null,
    drivetrain: 'RWD',
    color_name: color[0],
    color_hex: color[1],
    country: 'Нидерланды',
    status: 'unknown',
    notes,
    features: [],
    photos: [],
    demo: false,
  };
}

export async function collectRdw({ limit } = {}) {
  const max = Number(limit ?? process.env.REKORD_RDW_LIMIT ?? 900);
  const where =
    'merk="OPEL" AND handelsbenaming like "REKORD%" AND voertuigsoort="Personenauto" ' +
    'AND datum_eerste_toelating between "19770801" and "19861231"';
  const items = [];
  let skipped = 0;

  for (let offset = 0; items.length + skipped < max && offset < 5000; offset += PAGE) {
    const url = `${DATASET}?$select=${encodeURIComponent(
      'kenteken,handelsbenaming,inrichting,aantal_deuren,eerste_kleur,datum_eerste_toelating,' +
      'cilinderinhoud,aantal_cilinders,massa_ledig_voertuig,wielbasis',
    )}&$where=${encodeURIComponent(where)}&$order=${encodeURIComponent(
      'datum_eerste_toelating',
    )}&$limit=${PAGE}&$offset=${offset}`;

    const page = await fetchJson(url, { cacheMinutes: 60 });
    if (!Array.isArray(page) || !page.length) break;

    for (const row of page) {
      if (items.length + skipped >= max) break;
      if (!looksLikeRekordE(row)) {
        skipped += 1;
        continue;
      }
      const record = toRecord(row);
      if (!record) {
        skipped += 1;
        continue;
      }
      items.push(record);
    }
    if (page.length < PAGE) break;
  }

  const E1 = items.filter((i) => i.series === 'E1').length;
  return {
    items,
    detail: `RDW: ${items.length} машин Rekord E (E1 — ${E1}, E2 — ${items.length - E1}), отброшено ${skipped}`,
  };
}
