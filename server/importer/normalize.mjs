/** Приведение «сырых» записей из любых источников к канонической схеме реестра. */

export const ALIASES = {
  year: ['year', 'год', 'год выпуска', 'year_of_manufacture', 'model_year'],
  series: ['series', 'серия', 'поколение', 'generation', 'e1e2'],
  build_date: ['build_date', 'дата выпуска', 'production_date'],
  body: ['body', 'кузов', 'body_type', 'тип кузова'],
  doors: ['doors', 'двери', 'число дверей'],
  engine_label: ['engine', 'engine_label', 'двигатель', 'мотор', 'engine_name'],
  engine_code: ['engine_code', 'код двигателя', 'engine_id'],
  displacement: ['displacement', 'объем', 'объём', 'cc', 'engine_cc'],
  power: ['power', 'мощность', 'лс', 'hp', 'ps', 'power_hp'],
  fuel: ['fuel', 'топливо', 'fuel_type'],
  transmission: ['transmission', 'кпп', 'коробка', 'gearbox'],
  drivetrain: ['drivetrain', 'привод'],
  color_name: ['color', 'color_name', 'цвет', 'colour'],
  color_hex: ['color_hex', 'hex', 'код цвета'],
  country: ['country', 'страна'],
  city: ['city', 'город', 'location', 'регион'],
  price: ['price', 'цена', 'стоимость'],
  currency: ['currency', 'валюта'],
  mileage: ['mileage', 'пробег', 'km'],
  status: ['status', 'состояние', 'статус'],
  source: ['source', 'источник'],
  source_url: ['source_url', 'url', 'ссылка', 'link', 'listing_url'],
  source_id: ['source_id', 'kenteken', 'external_id', 'plate', 'госномер'],
  vin: ['vin', 'вин', 'chassis', 'номер кузова'],
  plate: ['plate', 'госномер', 'гос. номер', 'гос номер', 'номер', 'рег. номер', 'reg_number', 'license_plate', 'licenseplate'],
  owner: ['owner', 'владелец'],
  notes: ['notes', 'note', 'заметки', 'комментарий', 'описание'],
  features: ['features', 'опции', 'оснащение'],
  photos: ['photos', 'фото', 'images', 'фотографии'],
  demo: ['demo'],
};

const SERIES_RE = /\b(e\s?-?\s?1|e\s?-?\s?2)\b/i;

export const BODY_MAP = {
  'sedan2': 'sedan2', 'седан 2': 'sedan2', '2-дв. седан': 'sedan2', '2-door sedan': 'sedan2',
  'sedan4': 'sedan4', 'седан 4': 'sedan4', '4-дв. седан': 'sedan4', '4-door sedan': 'sedan4',
  'sedan': 'sedan4', 'седан': 'sedan4',
  'caravan3': 'caravan3', 'caravan 3': 'caravan3', '3-дв. универсал': 'caravan3',
  'caravan5': 'caravan5', 'caravan 5': 'caravan5', '5-дв. универсал': 'caravan5',
  'caravan': 'caravan5', 'универсал': 'caravan5', 'estate': 'caravan5', 'wagon': 'caravan5',
};

export const STATUS_MAP = {
  for_sale: 'for_sale', 'продаётся': 'for_sale', 'продается': 'for_sale', 'в продаже': 'for_sale',
  sold: 'sold', 'продана': 'sold', 'продано': 'sold',
  collection: 'collection', 'в коллекции': 'collection', 'коллекция': 'collection',
  unknown: 'unknown', 'неизвестно': 'unknown', 'судьба неизвестна': 'unknown',
  scrapped: 'scrapped', 'разобрана': 'scrapped', 'утиль': 'scrapped',
};

export const SOURCE_MAP = {
  drom: 'drom', 'drom.ru': 'drom', дром: 'drom',
  avito: 'avito', 'avito.ru': 'avito', авито: 'avito',
  auto_ru: 'auto_ru', 'auto.ru': 'auto_ru', autoru: 'auto_ru', авто: 'auto_ru',
  drive2: 'drive2', 'drive2.ru': 'drive2', драйв2: 'drive2',
  autoria: 'autoria', 'auto.ria': 'autoria', 'auto.ria.com': 'autoria', 'autoria': 'autoria', авториа: 'autoria',
  carspotter: 'carspotter',
  rdw: 'rdw', 'rdw.nl': 'rdw', 'opendata.rdw.nl': 'rdw', rdw_open_data: 'rdw',
  kufar: 'kufar', 'kufar.by': 'kufar', куфар: 'kufar',
  opelrekord: 'opelrekord', 'opelrekord.ru': 'opelrekord', форум: 'opelrekord',
  oldcarfoto: 'oldcarfoto', 'oldcarfoto.ru': 'oldcarfoto', олдкарфото: 'oldcarfoto',
  import: 'import', импорт: 'import',
  manual: 'manual', ручная: 'manual',
};

function pick(raw, field) {
  for (const key of ALIASES[field] || [field]) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') return raw[key];
    const lower = Object.keys(raw).find((k) => k.toLowerCase() === String(key).toLowerCase());
    if (lower && raw[lower] !== undefined && raw[lower] !== null && raw[lower] !== '') {
      return raw[lower];
    }
  }
  return undefined;
}

function num(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : null;
  const cleaned = String(value).replace(/[^\d.,-]/g, '').replace(/\s/g, '').replace(',', '.');
  if (!cleaned) return null;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function text(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

function boolish(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'boolean') return value;
  return /^(1|true|yes|да|демо)$/i.test(String(value).trim());
}

export { normalizePlate } from '../plate.mjs';

export function normalizeBody(value) {
  const key = String(value || '').toLowerCase().trim();
  if (!key) return null;
  if (BODY_MAP[key]) return BODY_MAP[key];
  const hit = Object.keys(BODY_MAP).find((k) => key.includes(k));
  if (hit) return BODY_MAP[hit];
  if (/caravan|универсал|estate|wagon/.test(key)) return /3/.test(key) ? 'caravan3' : 'caravan5';
  if (/2/.test(key) && /дв|door/.test(key)) return 'sedan2';
  return 'sedan4';
}

function normalizePhotos(value) {
  if (!value) return [];
  let list = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('[')) {
      try {
        list = JSON.parse(trimmed);
      } catch {
        list = trimmed.split(/[\n;|]/);
      }
    } else {
      list = trimmed.split(/[\n;|]/);
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (typeof item === 'string') return { url: item.trim(), year: null, caption: null };
      if (item && typeof item === 'object') {
        return {
          url: text(item.url || item.photo || item.src),
          year: num(item.year ?? item.год),
          caption: text(item.caption || item.подпись),
          kind: text(item.kind) || undefined,
        };
      }
      return null;
    })
    .filter((p) => p && p.url);
}

/**
 * @returns {{record: object|null, errors: string[]}}
 */
export function normalizeRecord(raw, opts = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return { record: null, errors: ['запись не является объектом'] };

  const year = num(pick(raw, 'year'));
  if (!year || year < 1977 || year > 1986) {
    errors.push(`год выпуска вне диапазона Rekord E (1977–1986): ${pick(raw, 'year') ?? '—'}`);
  }

  const body = normalizeBody(pick(raw, 'body'));
  if (!body) errors.push('не указан кузов');

  let series = text(pick(raw, 'series'));
  if (series) {
    const m = series.match(SERIES_RE);
    series = m ? m[1].replace(/[\s-]/g, '').toUpperCase() : null;
  }
  if (!series) series = year >= 1983 ? 'E2' : year <= 1982 ? 'E1' : 'E2';

  const engineLabel = text(pick(raw, 'engine_label'));
  const displacement = num(pick(raw, 'displacement'));
  const power = num(pick(raw, 'power'));
  const fuelRaw = text(pick(raw, 'fuel'));
  const fuel = fuelRaw
    ? /diesel|дизел/i.test(fuelRaw) ? 'diesel' : 'petrol'
    : /d/i.test(engineLabel || '') && /d$/.test((engineLabel || '').trim()) && !/td$/i.test(engineLabel || '')
      ? 'diesel'
      : 'petrol';

  const statusRaw = text(pick(raw, 'status'));
  const status = statusRaw ? STATUS_MAP[statusRaw.toLowerCase()] || 'unknown' : 'unknown';
  const sourceRaw = text(pick(raw, 'source')) || opts.source || 'import';
  const source = SOURCE_MAP[sourceRaw.toLowerCase()] || (opts.source || 'import');

  const featuresRaw = pick(raw, 'features');
  let features = [];
  if (Array.isArray(featuresRaw)) features = featuresRaw.map(String);
  else if (typeof featuresRaw === 'string' && featuresRaw.trim()) {
    features = featuresRaw.split(/[;,|]/).map((s) => s.trim()).filter(Boolean);
  }

  const record = {
    series,
    year,
    build_date: text(pick(raw, 'build_date')),
    body,
    doors: num(pick(raw, 'doors')) ?? (body === 'sedan2' ? 2 : body === 'caravan3' ? 3 : body === 'caravan5' ? 5 : 4),
    engine_label: engineLabel,
    engine_code: text(pick(raw, 'engine_code')),
    displacement,
    power,
    fuel,
    transmission: text(pick(raw, 'transmission')),
    drivetrain: text(pick(raw, 'drivetrain')) || 'RWD',
    color_name: text(pick(raw, 'color_name')),
    color_hex: text(pick(raw, 'color_hex')),
    country: text(pick(raw, 'country')),
    city: text(pick(raw, 'city')),
    price: num(pick(raw, 'price')),
    currency: text(pick(raw, 'currency')),
    mileage: num(pick(raw, 'mileage')),
    status,
    source,
    source_url: text(pick(raw, 'source_url')),
    source_id: text(pick(raw, 'source_id')),
    vin: text(pick(raw, 'vin')),
    plate: normalizePlate(pick(raw, 'plate')),
    owner: text(pick(raw, 'owner')),
    notes: text(pick(raw, 'notes')),
    features,
    demo: boolish(pick(raw, 'demo')),
    photos: normalizePhotos(pick(raw, 'photos')),
  };

  if (errors.length) return { record, errors };
  return { record, errors: [] };
}

export function fingerprint(record) {
  return [
    record.year,
    record.body,
    (record.engine_code || record.engine_label || '').toLowerCase().replace(/\s+/g, ''),
    (record.color_name || '').toLowerCase(),
    (record.city || '').toLowerCase(),
  ].join('|');
}
