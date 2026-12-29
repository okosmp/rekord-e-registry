import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all, get, run, carRow, nextRegistryNo, logChange, FIELDS } from './db.mjs';
import { ENGINES, CIS_COUNTRIES } from './reference.mjs';
import { fingerprint } from './importer/normalize.mjs';
import { normalizePlate } from './plate.mjs';
import { findDuplicateCandidates as findCarDuplicates } from './dupcars.mjs';
import { scheduleAutoRecognize } from './auto-recognize.mjs';

function drive2UrlVariants(url) {
  const s = String(url || '');
  if (!s) return [];
  if (!/drive2\.(ru|com)/i.test(s)) return [s];
  const out = new Set([s]);
  out.add(s.replace(/drive2\.ru/i, 'drive2.com'));
  out.add(s.replace(/drive2\.com/i, 'drive2.ru'));
  const m = s.match(/\/rekord\/(\d+)\/?$/i);
  if (m) out.add(`/rekord/${m[1]}`);
  return [...out].filter(Boolean);
}

const now = () => new Date().toISOString();

const SORTS = {
  year: 'year',
  power: 'power',
  displacement: 'displacement',
  mileage: 'mileage',
  price: 'price',
  updated_at: 'updated_at',
  registry_no: 'registry_no',
  color_name: 'color_name',
};

export function listCars(params = {}) {
  const where = [];
  const args = [];

  if (params.series) { where.push('series = ?'); args.push(params.series); }
  if (params.body) { where.push('body = ?'); args.push(params.body); }
  if (params.engine) { where.push('(engine_code = ? OR engine_label = ?)'); args.push(params.engine, params.engine); }
  if (params.color) { where.push('color_name = ?'); args.push(params.color); }
  if (params.status) { where.push('status = ?'); args.push(params.status); }
  if (params.country) { where.push('country = ?'); args.push(params.country); }
  if (params.cis) {
    where.push(`country IN (${CIS_COUNTRIES.map(() => '?').join(',')})`);
    args.push(...CIS_COUNTRIES);
  }
  if (params.source) { where.push('source = ?'); args.push(params.source); }
  if (params.yearFrom) { where.push('year >= ?'); args.push(Number(params.yearFrom)); }
  if (params.yearTo) { where.push('year <= ?'); args.push(Number(params.yearTo)); }
  // Текстовый поиск выполняется в JS (SQLite lower() не умеет кириллицу).
  const qRaw = params.q ? String(params.q).trim() : null;
  const qLower = qRaw ? qRaw.toLowerCase() : null;

  const sortCol = SORTS[params.sort] || 'year';
  const dir = String(params.dir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const sql = `SELECT * FROM cars ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${sortCol} ${dir}, registry_no ASC`;

  let rows = all(sql, args).map(carRow);
  if (qRaw) {
    const normPlate = (v) => String(v || '').toUpperCase().replace(/\s+/g, '').replace(/[A-Z]/g, (ch) => ({
      A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х',
    }[ch] || ch));
    const qPlate = normPlate(qRaw);
    rows = rows.filter((c) => {
      const hay = [
        c.registry_no, c.color_name, c.color_simple, c.city, c.country, c.notes,
        c.engine_label, c.engine_code, c.vin, c.plate, c.owner, c.body, c.series,
        c.status, c.source, c.features && (Array.isArray(c.features) ? c.features.join(' ') : c.features),
        c.build_date, c.transmission, c.fuel, c.drivetrain,
      ].map((v) => (v == null ? '' : String(v).toLowerCase())).join(' ');
      if (hay.includes(qLower)) return true;
      if (qPlate) {
        const pNorm = normPlate(c.plate);
        if (pNorm && pNorm.includes(qPlate)) return true;
      }
      return false;
    });
  }
  // Спорные фото убраны из реестра до решения пользователя.
  const photos = all('SELECT * FROM photos WHERE COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0 ORDER BY (year IS NULL), year ASC, position ASC, id ASC');
  const byCar = new Map();
  for (const p of photos) {
    if (!byCar.has(p.car_id)) byCar.set(p.car_id, []);
    byCar.get(p.car_id).push(p);
  }
  return rows.map((c) => ({ ...c, photos: byCar.get(c.id) || [] }));
}

export function getCar(id) {
  const row = get('SELECT * FROM cars WHERE id = ? OR registry_no = ?', [id, id]);
  if (!row) return null;
  const car = carRow(row);
  car.photos = all('SELECT * FROM photos WHERE car_id = ? AND COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0 ORDER BY (year IS NULL), year ASC, position ASC, id ASC', [car.id]);
  car.history = all('SELECT * FROM changes WHERE car_id = ? ORDER BY id DESC LIMIT 100', [car.id]);
  return car;
}

export function stats() {
  const total = get('SELECT COUNT(*) AS n FROM cars').n;
  const photos = get('SELECT COUNT(*) AS n FROM photos WHERE COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0').n;
  const disputedPhotos = get('SELECT COUNT(*) AS n FROM photos WHERE disputed = 1').n;
  const bySeries = all('SELECT series, COUNT(*) AS n FROM cars GROUP BY series').reduce((acc, r) => {
    acc[r.series] = r.n;
    return acc;
  }, {});
  const byStatus = all('SELECT status, COUNT(*) AS n FROM cars GROUP BY status').reduce((acc, r) => {
    acc[r.status] = r.n;
    return acc;
  }, {});
  const bySource = all('SELECT source, COUNT(*) AS n FROM cars GROUP BY source ORDER BY n DESC').map((r) => ({
    source: r.source,
    count: r.n,
  }));
  const byCountry = all(
    'SELECT country, COUNT(*) AS n FROM cars WHERE country IS NOT NULL GROUP BY country ORDER BY n DESC',
  ).map((r) => ({ country: r.country, count: r.n }));
  const cis = all(
    `SELECT COUNT(*) AS n FROM cars WHERE country IN (${CIS_COUNTRIES.map(() => '?').join(',')})`,
    CIS_COUNTRIES,
  )[0]?.n ?? 0;
  const byYear = all('SELECT year, COUNT(*) AS n FROM cars GROUP BY year ORDER BY year').map((r) => ({ year: r.year, count: r.n }));
  const byBody = all('SELECT body, COUNT(*) AS n FROM cars GROUP BY body ORDER BY n DESC').map((r) => ({ body: r.body, count: r.n }));
  const byColorSimple = all("SELECT color_simple, COUNT(*) AS n FROM cars WHERE color_simple IS NOT NULL AND color_simple <> '' GROUP BY color_simple ORDER BY n DESC").map((r) => ({ color: r.color_simple, count: r.n }));
  const byColorName = all("SELECT color_name, COUNT(*) AS n FROM cars WHERE color_name IS NOT NULL AND color_name <> '' GROUP BY color_name ORDER BY n DESC").map((r) => ({ color: r.color_name, count: r.n }));
  const byEngine = all("SELECT engine_label, COUNT(*) AS n FROM cars WHERE engine_label IS NOT NULL AND engine_label <> '' GROUP BY engine_label ORDER BY n DESC").map((r) => ({ engine: r.engine_label, count: r.n }));
  const noPlate = get("SELECT COUNT(*) AS n FROM cars WHERE plate IS NULL OR plate = ''").n;
  const noPhoto = get('SELECT COUNT(*) AS n FROM cars c WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.car_id = c.id AND COALESCE(p.disputed, 0) = 0)').n;
  const noVin = get("SELECT COUNT(*) AS n FROM cars WHERE vin IS NULL OR vin = ''").n;
  const years = get('SELECT MIN(year) AS min, MAX(year) AS max FROM cars') || {};
  const lastRun = get('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1');
  const updated = get('SELECT MAX(updated_at) AS ts FROM cars');
  return {
    total,
    photos,
    disputedPhotos,
    bySeries,
    byStatus,
    bySource,
    byCountry,
    cis,
    yearMin: years.min,
    yearMax: years.max,
    lastSync: lastRun && lastRun.status === 'done' ? lastRun.finished_at : null,
    lastUpdated: updated?.ts || null,
    byYear,
    byBody,
    byColorSimple,
    byColorName,
    byEngine,
    noPlate,
    noPhoto,
    noVin,
  };
}

const RUSSIAN_COLOR_WORDS = new Set([
  'зелёный','зеленый','красный','серый','коричневый','белый','серебристый','золотистый','золотой','бирюзовый',
  'жёлтый','желтый','синий','голубой','бежевый','чёрный','черный','оранжевый','розовый','бордовый',
  'антрацит','стальной','вишневый','вишнёвый',
]);

function normalizeColorSimple(value) {
  if (value === null || value === undefined) return value;
  const s = String(value).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  const map = {
    'тёмно-синий': 'синий', 'темно-синий': 'синий',
    'тёмно-серый': 'серый', 'темно-серый': 'серый',
    'тёмно-зелёный': 'зелёный', 'темно-зеленый': 'зелёный',
    'вишневый': 'красный', 'вишнёвый': 'красный',
    'стальной': 'серебристый',
    'антрацит': 'серый',
    'золотой': 'золотистый',
    'васильковый': 'голубой',
  };
  if (map[s]) return map[s];
  // унификация ё/е
  const e = s.replace(/ё/g, 'е');
  for (const key of Object.keys(map)) {
    if (key.replace(/ё/g, 'е') === e) return map[key];
  }
  // если значение уже в каноническом наборе (с ё)
  const canon = ['красный','оранжевый','жёлтый','зелёный','голубой','синий','фиолетовый','розовый','коричневый','белый','серый','чёрный','бежевый','золотистый','серебристый','бирюзовый'];
  if (canon.includes(s)) return s;
  // попытка сопоставить без ё
  const canonE = canon.map((c) => c.replace(/ё/g, 'е'));
  const idx = canonE.indexOf(e);
  if (idx >= 0) return canon[idx];
  return s;
}

function normalizeColorName(value) {
  if (value === null || value === undefined) return value;
  const s = String(value).trim();
  if (!s) return null;
  // оставляем только немецкие/латинские названия; русские цветовые слова убираем
  if (RUSSIAN_COLOR_WORDS.has(s.toLowerCase())) return null;
  if (/[А-Яа-яЁё]/.test(s)) return null; // кириллица — не немецкое название
  return s;
}

function normalizeCountry(value) {
  if (value === null || value === undefined) return value;
  const s = String(value).trim();
  if (!s) return value;
  if (s.toLowerCase() === 'ссср' || s.toLowerCase() === 'ussr' || s.toLowerCase() === 'su') return 'СССР';
  return s;
}

function fillFromReference(record) {
  if (!record.engine_code) return record;
  const ref = ENGINES.find((e) => e.code.toLowerCase() === String(record.engine_code).toLowerCase());
  if (!ref) return record;
  return {
    ...record,
    engine_label: record.engine_label || ref.label,
    displacement: record.displacement ?? ref.cc,
    power: record.power ?? ref.ps,
    fuel: record.fuel || ref.fuel,
  };
}

function insertCar(record, extra = {}) {
  if (record && record.country) record.country = normalizeCountry(record.country);
  if (record && record.color_simple) record.color_simple = normalizeColorSimple(record.color_simple);
  if (record && Object.prototype.hasOwnProperty.call(record, 'color_name')) record.color_name = normalizeColorName(record.color_name);
  const id = randomUUID();
  const ts = now();
  const registryNo = nextRegistryNo(record.year, record.series);
  const sourcesJson = JSON.stringify(record.sources && record.sources.length ? record.sources : (record.source ? [record.source] : []));
  run(
    `INSERT INTO cars (      id, registry_no, series, year, build_date, body, body_source, doors, engine_label, engine_code,
      displacement, power, fuel, transmission, drivetrain, color_name, color_hex, country, city, city_source, region, price,
      currency, mileage, status, source, source_url, source_id, vin, plate, plate_source, owner, notes, features, demo,
      sources, created_at, updated_at, last_seen_at, year_confidence)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id, registryNo, record.series, record.year, record.build_date ?? null, record.body, record.body_source ?? 'import',
      record.doors ?? null, record.engine_label ?? null, record.engine_code ?? null,
      record.displacement ?? null, record.power ?? null, record.fuel ?? null,
      record.transmission ?? null, record.drivetrain ?? 'RWD', record.color_name ?? null,
      record.color_hex ?? null, record.country ?? null, record.city ?? null,
      record.city_source ?? 'manual', record.region ?? null, record.price ?? null, record.currency ?? null, record.mileage ?? null,
      record.status ?? 'unknown', record.source ?? 'manual', record.source_url ?? null,
      record.source_id ?? null, record.vin ?? null, record.plate ?? null, record.plate_source ?? null, record.owner ?? null, record.notes ?? null,
      JSON.stringify(record.features ?? []), record.demo ? 1 : 0,
      sourcesJson, ts, ts, ts, record.year_confidence ?? 'high',
    ],
  );
  for (const [idx, photo] of (record.photos ?? []).entries()) {
    addPhotoRow(id, photo, idx);
  }
  logChange({
    car_id: id,
    registry_no: registryNo,
    action: 'create',
    note: extra.note || 'Запись создана',
    new_value: `${record.year} ${record.body}`,
  });
  return { id, registryNo };
}

function addPhotoRow(carId, photo, position) {
  run(
    `INSERT INTO photos (car_id, url, year, caption, kind, position, created_at)
     VALUES (?,?,?,?,?,?,?)`,
    [carId, photo.url, photo.year ?? null, photo.caption ?? null, photo.kind ?? 'listing', position ?? 0, now()],
  );
  // Новое фото — сразу ставим машину в очередь на распознавание (в облаке).
  scheduleAutoRecognize(carId, 'photo');
}

/**
 * Вставка или слияние записи. Дедупликация: VIN → source_url → отпечаток
 * (год + кузов + мотор + цвет + город).
 */
export function applyRecord(rawRecord, opts = {}) {
  const { dryRun = false, note = 'Импорт' } = opts;
  const record = fillFromReference(rawRecord);
  if (record.country) record.country = normalizeCountry(record.country);
  if (record.color_simple) record.color_simple = normalizeColorSimple(record.color_simple);
  if (Object.prototype.hasOwnProperty.call(record, 'color_name')) record.color_name = normalizeColorName(record.color_name);
  if (record.plate && !record.plate_source) record.plate_source = 'import';

  let existing = null;
  // Внешний идентификатор источника (например, kenteken в RDW) — самый точный ключ.
  if (record.source_id) {
    existing = get('SELECT * FROM cars WHERE source = ? AND source_id = ? LIMIT 1', [
      record.source, record.source_id,
    ]);
  }
  if (!existing && record.vin && !record.demo) {
    existing = get('SELECT * FROM cars WHERE upper(vin) = upper(?) LIMIT 1', [record.vin]);
  }
  if (!existing && record.source_url) {
    existing = get('SELECT * FROM cars WHERE source_url = ? LIMIT 1', [record.source_url]);
  }
  // Источник мог быть уже записан в массиве sources другой карточки
  // (машина известна из нескольких мест) — ищем по вхождению URL или его id.
  if (!existing && record.source_url) {
    const variants = drive2UrlVariants(record.source_url);
    const rows = all('SELECT * FROM cars');
    existing = rows.find((r) => {
      let sources = [];
      try { sources = JSON.parse(r.sources || '[]'); } catch { sources = []; }
      const hay = [r.source_url, ...sources, r.notes].map((v) => String(v || ''));
      return variants.some((u) => hay.some((h) => h.includes(u)));
    }) || null;
  }
  // Drive2: одна и та же машина часто уже есть из другого источника под именем
  // владельца + год + мотор + город. Схлопываем, чтобы не плодить дубли.
  if (!existing && record.source === 'drive2' && record.owner && record.year && record.engine_label && record.city) {
    const rows = all('SELECT * FROM cars WHERE year = ?', [record.year]);
    existing = rows.find((r) => {
      const c = carRow(r);
      return c.owner === record.owner
        && String(c.engine_label || '').toLowerCase() === String(record.engine_label).toLowerCase()
        && String(c.city || '').toLowerCase() === String(record.city).toLowerCase();
    }) || null;
  }
  if (!existing && record.plate && !record.demo) {
    existing = get('SELECT * FROM cars WHERE upper(plate) = upper(?) LIMIT 1', [record.plate]);
  }
  // Отпечаток «год + кузов + мотор + цвет + город» схлопывает одинаковые по
  // описанию машины, поэтому для записей с внешним id он не применяется:
  // иначе сотня седанов одного цвета превратилась бы в одну запись.
  // Город сам по себе не признак дубликата (много одинаковых машин в одном
  // городе), поэтому отпечаток применяется только когда указан цвет.
  if (!existing && !record.source_id && record.color_name) {
    const fp = fingerprint(record);
    const candidates = all('SELECT * FROM cars WHERE year = ? AND body = ?', [record.year, record.body]);
    existing = candidates.find((c) => fingerprint(carRow(c)) === fp) || null;
  }
  if (!existing && record.vin) {
    existing = get('SELECT * FROM cars WHERE upper(vin) = upper(?) LIMIT 1', [record.vin]);
  }

  if (!existing) {
    if (dryRun) return { action: 'created', id: null, registryNo: '(dry-run)', changes: ['новая запись'] };
    const { id, registryNo } = insertCar(record, { note: `${note}: новая запись` });
    return { action: 'created', id, registryNo, changes: ['новая запись'] };
  }

  const current = carRow(existing);
  const changes = [];
  const updates = {};
  for (const field of FIELDS) {
    if (field === 'demo') continue;
    // Ручной номер имеет приоритет: импорт не перезаписывает.
    if (field === 'plate' && (current.plate_source === 'manual' || current.plate_source === 'human' || current.plate_source === 'platesmania' || current.source === 'platesmania')) continue;
    // Источник не перезаписываем: машина может быть известна из нескольких мест,
    // и прежний источник не должен стираться при импорте из нового.
    if (field === 'source' || field === 'source_url' || field === 'source_id') continue;
    if (!(field in record)) continue;
    const incoming = record[field];
    if (incoming === null || incoming === undefined || incoming === '') continue;
    // Поля, которые пользователь правил вручную (последняя запись в истории
    // с пометкой «Ручное»), синхронизация не перезаписывает: иначе ручные
    // исправления года/серии/цвета и т.п. откатывались бы при следующем sync.
    const manualEdit = get(
      "SELECT 1 FROM changes WHERE car_id = ? AND field = ? AND note LIKE '%Ручное%' ORDER BY id DESC LIMIT 1",
      [current.id, field],
    );
    if (manualEdit) continue;
    // Ручной цвет имеет приоритет: импорт/синхронизация не перезаписывают
    // подтверждённое человеком значение (аналогично ручному номеру).
    if ((field === 'color_simple' || field === 'color_name') && (current.color_source === 'manual' || current.color_source === 'human')) continue;
    // Уже распознанный/указанный цвет не перезаписываем при импорте из другого
    // источника: иначе цвет, полученный из фото или вручную, затирался бы.
    if ((field === 'color_simple' || field === 'color_name') && current[field]) continue;
    // Ручной кузов также не перезаписываем при импорте.
    if (field === 'body' && (current.body_source === 'manual' || current.body_source === 'human')) continue;
    // Ручной город (city_source) импорт не перезаписывает.
    if ((field === 'city' || field === 'city_source') && (current.city_source === 'manual' || current.city_source === 'human')) continue;
    // Ручная серия также не перезаписывается при импорте.
    if (field === 'series' && (current.series_source === 'manual' || current.series_source === 'human')) continue;
    const before = field === 'features' ? current.features : current[field];
    const after = incoming;
    const same = field === 'features'
      ? JSON.stringify(before ?? []) === JSON.stringify(after ?? [])
      : String(before ?? '') === String(after ?? '');
    if (!same) {
      updates[field] = field === 'features' ? JSON.stringify(after) : after;
      changes.push(field);
    }
  }
  if (current.demo && !record.demo) {
    updates.demo = 0;
    changes.push('demo');
  }

  // Объединить источники: если машина уже известна из другого места, добавить
  // новый источник в список, не стирая прежний.
  const mergedSources = [...new Set([
    ...(current.sources || []),
    ...(record.sources || []),
    ...(record.source ? [record.source] : []),
  ].filter(Boolean))];
  if (JSON.stringify(mergedSources) !== JSON.stringify(current.sources || [])) {
    updates.sources = JSON.stringify(mergedSources);
    changes.push('sources');
  }

  const newPhotos = (record.photos ?? []).filter((p) => {
    const known = all('SELECT url FROM photos WHERE car_id = ?', [current.id]).map((r) => r.url);
    return p.url && !known.includes(p.url);
  });

  if (!changes.length && !newPhotos.length) {
    return { action: 'unchanged', id: current.id, registryNo: current.registry_no, changes: [] };
  }
  if (dryRun) {
    return {
      action: 'updated',
      id: current.id,
      registryNo: current.registry_no,
      changes: [...changes, ...newPhotos.map(() => 'фото')],
    };
  }

  if (updates.plate && !(current.plate_source === 'manual' || current.plate_source === 'human' || current.plate_source === 'platesmania' || current.source === 'platesmania')) {
    updates.plate_source = 'import';
  }
  if (Object.keys(updates).length) {
    const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    run(`UPDATE cars SET ${sets}, updated_at = ?, last_seen_at = ? WHERE id = ?`, [
      ...Object.values(updates), now(), now(), current.id,
    ]);
    for (const field of changes) {
      if (field === 'demo') continue;
      logChange({
        car_id: current.id,
        registry_no: current.registry_no,
        action: 'update',
        field,
        old_value: field === 'features' ? JSON.stringify(current.features) : current[field],
        new_value: updates[field],
        note: note,
      });
    }
  } else {
    run('UPDATE cars SET last_seen_at = ? WHERE id = ?', [now(), current.id]);
  }

  const base = all('SELECT id FROM photos WHERE car_id = ?', [current.id]).length;
  newPhotos.forEach((p, idx) => addPhotoRow(current.id, p, base + idx));

  return {
    action: 'updated',
    id: current.id,
    registryNo: current.registry_no,
    changes: [...changes, ...newPhotos.map(() => 'фото')],
  };
}

export function findDuplicatesForRecord(rawRecord) {
  const record = fillFromReference(rawRecord);
  const matches = new Map();
  const add = (row) => {
    if (!row) return;
    const car = carRow(row);
    if (!matches.has(car.id)) matches.set(car.id, car);
  };
  if (record.source_id) {
    const row = get('SELECT * FROM cars WHERE source = ? AND source_id = ? LIMIT 1', [record.source, record.source_id]);
    add(row);
  }
  if (record.vin && !record.demo) {
    all('SELECT * FROM cars WHERE upper(vin) = upper(?)', [record.vin]).forEach(add);
  }
  if (record.source_url) {
    const row = get('SELECT * FROM cars WHERE source_url = ? LIMIT 1', [record.source_url]);
    add(row);
  }
  if (record.plate && !record.demo) {
    all('SELECT * FROM cars WHERE upper(plate) = upper(?)', [record.plate]).forEach(add);
  }
  // Тот же файл/ссылка фото уже есть у другой машины — вероятно, это дубль.
  const photoUrls = (record.photos || []).map((p) => p && p.url).filter(Boolean);
  if (photoUrls.length) {
    const marks = photoUrls.map(() => '?').join(',');
    all(`SELECT DISTINCT c.* FROM photos p JOIN cars c ON c.id = p.car_id WHERE p.url IN (${marks}) LIMIT 20`, photoUrls).forEach(add);
  }
  if (!record.source_id) {
    const fp = fingerprint(record);
    const candidates = all('SELECT * FROM cars WHERE year = ? AND body = ?', [record.year, record.body]);
    for (const row of candidates) {
      if (fingerprint(carRow(row)) === fp) add(row);
    }
  }
  return [...matches.values()];
}

export function createCar(record, opts = {}) {
  const prepared = fillFromReference({ ...record, source: record.source || 'manual', demo: !!record.demo, plate: normalizePlate(record.plate), plate_source: record.plate ? 'manual' : null, body_source: record.body_source || 'manual' });
  const { id, registryNo } = insertCar(prepared, { note: opts.note || 'Добавлено вручную' });
  return { id, registryNo };
}

export function updateCar(id, patch, opts = {}) {
  const current = getCar(id);
  if (!current) return null;
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'plate')) {
    patch.plate = normalizePlate(patch.plate);
    if (!Object.prototype.hasOwnProperty.call(patch, 'plate_source')) {
      patch.plate_source = patch.plate ? 'manual' : null;
    }
  }
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'country')) {
    patch.country = normalizeCountry(patch.country);
  }
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'color_simple')) {
    patch.color_simple = normalizeColorSimple(patch.color_simple);
  }
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'color_name')) {
    patch.color_name = normalizeColorName(patch.color_name);
  }
  // Ручной цвет: при редактировании color_simple/color_name помечаем источник
  // как 'manual', чтобы автоматическое распознавание и импорт не перезаписывали
  // подтверждённое человеком значение и могли использовать его как эталон.
  if (patch && (Object.prototype.hasOwnProperty.call(patch, 'color_simple') || Object.prototype.hasOwnProperty.call(patch, 'color_name'))) {
    if (!Object.prototype.hasOwnProperty.call(patch, 'color_source')) {
      const v = patch.color_simple ?? patch.color_name;
      if (v !== null && v !== undefined && String(v).trim() !== '') {
        patch.color_source = 'manual';
      }
    }
  }
  // Ручной кузов имеет приоритет: импорт и распознавание не перезаписывают
  // подтверждённое человеком значение.
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'body')) {
    if (!Object.prototype.hasOwnProperty.call(patch, 'body_source')) {
      patch.body_source = 'manual';
    }
  }
  // Ручная серия имеет приоритет.
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'series')) {
    if (!Object.prototype.hasOwnProperty.call(patch, 'series_source')) {
      patch.series_source = 'manual';
    }
  }
  const updates = {};
  const changed = [];
  // При смене года выпуска пересчитываем номер в реестре (RE-ГГГГ-NNN),
  // иначе номер оставался бы привязан к старому году.
  if ('year' in patch) {
    const newY = Number(patch.year);
    if (Number.isFinite(newY) && newY !== current.year) {
      const newNo = nextRegistryNo(newY, 'series' in patch ? patch.series : current.series);
      updates.registry_no = newNo;
      const cid = logChange({
        car_id: current.id,
        registry_no: current.registry_no,
        action: 'update',
        field: 'registry_no',
        old_value: current.registry_no,
        new_value: newNo,
        note: opts.note || 'Ручное редактирование',
        batch_id: opts.batchId,
      });
      changed.push({ field: 'registry_no', before: current.registry_no, after: newNo, changeId: cid });
    }
  }
  for (const field of FIELDS) {
    if (!(field in patch)) continue;
    const after = (field === 'features' || field === 'sources') ? JSON.stringify(patch[field] ?? []) : patch[field];
    const before = (field === 'features' || field === 'sources') ? JSON.stringify(current[field] ?? []) : current[field];
    const comparable = field === 'demo' ? Number(!!after) : after;
    if (String(before ?? '') === String(comparable ?? '')) continue;
    updates[field] = field === 'demo' ? Number(!!patch[field]) : after;
    const cid = logChange({
      car_id: current.id,
      registry_no: current.registry_no,
      action: 'update',
      field,
      old_value: before,
      new_value: after,
      note: opts.note || 'Ручное редактирование',
      batch_id: opts.batchId,
    });
    changed.push({ field, before, after, changeId: cid });
  }
  if (!changed.length) return { car: current, changed: [] };

  const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
  run(`UPDATE cars SET ${sets}, updated_at = ? WHERE id = ?`, [...Object.values(updates), now(), current.id]);
  return { car: getCar(current.id), changed };
}

export function deleteCar(id, opts = {}) {
  const current = getCar(id);
  if (!current) return false;
  run('DELETE FROM photos WHERE car_id = ?', [current.id]);
  run('DELETE FROM cars WHERE id = ?', [current.id]);
  logChange({
    car_id: current.id,
    registry_no: current.registry_no,
    action: 'delete',
    note: opts.note || 'Запись удалена',
  });
  return true;
}

export function addPhoto(carId, photo) {
  const car = getCar(carId);
  if (!car) return null;
  addPhotoRow(car.id, photo, car.photos.length);
  // Обнаружение дублей при добавлении фото: если такой URL уже есть
  // в карточке другой машины, новое фото помечаем спорным, а не видимым.
  try {
    const newRow = get('SELECT id FROM photos WHERE car_id = ? AND url = ? ORDER BY id DESC LIMIT 1', [car.id, photo.url]);
    if (newRow) {
      const dup = get('SELECT car_id FROM photos WHERE url = ? AND car_id <> ? LIMIT 1', [photo.url, car.id]);
      if (dup) {
        run('UPDATE photos SET disputed = 1, disputed_reason = ?, disputed_at = ? WHERE id = ?', [
          'duplicate of existing photo in another car', now(), newRow.id,
        ]);
      }
    }
  } catch (e) { /* не ломаем добавление фото */ }
  logChange({ car_id: car.id, registry_no: car.registry_no, action: 'update', field: 'фото', new_value: photo.url });
  return getCar(car.id);
}

export function deletePhoto(photoId) {
  const row = get('SELECT * FROM photos WHERE id = ?', [Number(photoId)]);
  if (!row) return false;
  run('DELETE FROM photos WHERE id = ?', [row.id]);
  return true;
}

export function updatePhotoAttr(photoId, patch) {
  const row = get('SELECT * FROM photos WHERE id = ?', [Number(photoId)]);
  if (!row) return null;
  const fields = [];
  const values = [];
  if (patch.angle !== undefined) { fields.push('angle = ?'); values.push(patch.angle); }
  if (patch.photo_type !== undefined) { fields.push('photo_type = ?'); values.push(patch.photo_type); }
  if (!fields.length) return row;
  fields.push("attr_source = 'human'");
  values.push(Number(photoId));
  run(`UPDATE photos SET ${fields.join(', ')} WHERE id = ?`, values);
  return get('SELECT * FROM photos WHERE id = ?', [Number(photoId)]);
}

export function recentChanges(limit = 40) {
  return all('SELECT * FROM changes ORDER BY id DESC LIMIT ?', [Number(limit) || 40]);
}

/* ---------- поиск и слияние возможных дубликатов ---------- */

function isDismissed(a, b) {
  return !!get('SELECT 1 FROM duplicate_dismissals WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)', [a, b, b, a]);
}

function findDuplicateCandidatesLegacy() {
  const cars = all('SELECT * FROM cars ORDER BY year, registry_no').map(carRow);
  const photos = all('SELECT * FROM photos WHERE COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0 ORDER BY (year IS NULL), year ASC, position ASC, id ASC');
  const byCar = new Map();
  for (const p of photos) {
    if (!byCar.has(p.car_id)) byCar.set(p.car_id, []);
    byCar.get(p.car_id).push(p);
  }
  for (const c of cars) c.photos = byCar.get(c.id) || [];

  const groups = [];
  const seen = new Set();

  function addGroup(reason, key, list) {
    if (list.length < 2) return;
    // отфильтровать пары, которые уже отклонены
    const filtered = list.filter((c, i) =>
      list.some((other, j) => j !== i && !isDismissed(c.id, other.id)),
    );
    if (filtered.length < 2) return;
    const ids = filtered.map((c) => c.id).sort().join('|');
    if (seen.has(ids)) return;
    seen.add(ids);
    groups.push({ reason, key, cars: filtered });
  }

  // по госномеру
  const byPlate = new Map();
  for (const c of cars) {
    if (!c.plate) continue;
    const k = normalizePlate(c.plate);
    if (!k) continue;
    if (!byPlate.has(k)) byPlate.set(k, []);
    byPlate.get(k).push(c);
  }
  for (const [k, list] of byPlate) addGroup('одинаковый гос. номер', k, list);

  // по VIN / номеру кузова
  const byVin = new Map();
  for (const c of cars) {
    if (!c.vin) continue;
    const k = String(c.vin).toUpperCase().trim();
    if (!byVin.has(k)) byVin.set(k, []);
    byVin.get(k).push(c);
  }
  for (const [k, list] of byVin) addGroup('одинаковый VIN / номер кузова', k, list);

  // по отпечатку «год + кузов + мотор + цвет + город»
  const byFp = new Map();
  for (const c of cars) {
    if (!c.city || !c.engine_label || !c.color_name) continue;
    const k = [c.year, c.body, c.engine_label, c.color_name || '', c.city].join('|').toLowerCase();
    if (!byFp.has(k)) byFp.set(k, []);
    byFp.get(k).push(c);
  }
  for (const [k, list] of byFp) addGroup('совпадают год, кузов, мотор, цвет и город', k, list);

  // --- нечёткое сравнение (Левенштейн) по госномеру и VIN ---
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

  // похожие госномера (расстояние <= 2, длина >= 6)
  const plates = cars.filter((c) => c.plate).map((c) => ({ c, norm: String(c.plate).toUpperCase().replace(/\s+/g, '') }));
  const plateGroups = new Map();
  for (let i = 0; i < plates.length; i++) {
    for (let j = i + 1; j < plates.length; j++) {
      const a = plates[i], b = plates[j];
      if (a.norm.length < 6 || b.norm.length < 6) continue;
      if (Math.abs(a.norm.length - b.norm.length) > 2) continue;
      if (lev(a.norm, b.norm) <= 2) {
        const key = [a.c.id, b.c.id].sort().join('|');
        if (!plateGroups.has(key)) plateGroups.set(key, [a.c, b.c]);
      }
    }
  }
  for (const list of plateGroups.values()) addGroup('похожий гос. номер (возможная опечатка)', list.map((c) => c.plate).join(' / '), list);

  // похожие VIN (расстояние <= 2)
  const vins = cars.filter((c) => c.vin && String(c.vin).length >= 8).map((c) => ({ c, norm: String(c.vin).toUpperCase().replace(/\s+/g, '') }));
  const vinGroups = new Map();
  for (let i = 0; i < vins.length; i++) {
    for (let j = i + 1; j < vins.length; j++) {
      const a = vins[i], b = vins[j];
      if (Math.abs(a.norm.length - b.norm.length) > 2) continue;
      if (lev(a.norm, b.norm) <= 2) {
        const key = [a.c.id, b.c.id].sort().join('|');
        if (!vinGroups.has(key)) vinGroups.set(key, [a.c, b.c]);
      }
    }
  }
  for (const list of vinGroups.values()) addGroup('похожий VIN (возможная опечатка)', list.map((c) => c.vin).join(' / '), list);

  // --- перцептивный хэш главных фото (pHash) ---
  // Машины без номера могут быть одним и тем же экземпляром из разных
  // источников: сравниваем хэши первых фото по расстоянию Хэмминга.
  // Одинаковый хэш у четырёх и более машин — это не дубли, а переиспользованная
  // картинка (ошибка импорта); такие пары не предлагаем к слиянию, их собирает
  // findReusedPhotos().
  const hashCarCount = new Map();
  for (const c of cars) {
    const seen = new Set();
    for (const p of c.photos || []) {
      if (!p.phash || seen.has(p.phash)) continue;
      seen.add(p.phash);
      hashCarCount.set(p.phash, (hashCarCount.get(p.phash) || 0) + 1);
    }
  }
  const hashed = [];
  for (const c of cars) {
    const photo = (c.photos || []).find((p) => p.phash && /^[0-9a-f]{8,16}$/i.test(p.phash)
      && (hashCarCount.get(p.phash) || 0) < 4);
    if (photo) hashed.push({ c, hash: BigInt(`0x${photo.phash}`) });
  }
  const popcount = (x) => {
    let n = 0;
    while (x !== 0n) {
      x &= x - 1n;
      n += 1;
    }
    return n;
  };
  const photoGroups = new Map();
  for (let i = 0; i < hashed.length; i++) {
    for (let j = i + 1; j < hashed.length; j++) {
      const distance = popcount(hashed[i].hash ^ hashed[j].hash);
      if (distance > 8) continue;
      const a = hashed[i].c;
      const b = hashed[j].c;
      const key = [a.id, b.id].sort().join('|');
      if (!photoGroups.has(key)) photoGroups.set(key, [a, b]);
    }
  }
  for (const list of photoGroups.values()) addGroup('похожие фотографии (перцептивный хэш)', list.map((c) => c.registry_no).join(' / '), list);

  return groups;
}

/**
 * Фотографии, прикреплённые к нескольким машинам (обычно ошибка импорта:
 * одно изображение записалось в чужие карточки). Возвращает группы с адресом,
 * хэшем и списком машин.
 */
export function findReusedPhotos(minCars = 3) {
  const rows = all(
    `SELECT p.phash, p.url, p.car_id, c.registry_no
       FROM photos p JOIN cars c ON c.id = p.car_id
      WHERE p.phash IS NOT NULL AND p.phash <> ''
      ORDER BY p.phash, p.car_id`,
  );
  const byHash = new Map();
  for (const row of rows) {
    if (!byHash.has(row.phash)) byHash.set(row.phash, { hash: row.phash, urls: new Set(), cars: new Map() });
    const group = byHash.get(row.phash);
    group.urls.add(row.url);
    group.cars.set(row.car_id, row.registry_no);
  }
  return [...byHash.values()]
    .filter((g) => g.cars.size >= minCars)
    .map((g) => ({
      hash: g.hash,
      count: g.cars.size,
      urls: [...g.urls].slice(0, 5),
      cars: [...g.cars].map(([id, registry_no]) => ({ id, registry_no })),
    }))
    .sort((a, b) => b.count - a.count);
}

function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let c = 0;
  while (x) { c += Number(x & 1n); x >>= 1n; }
  return c;
}

export function findCvDuplicates(threshold = 10) {
  const photos = all(
    `SELECT p.id, p.car_id, p.url, p.dhash, p.color_hash, p.orb_count, c.registry_no
       FROM photos p JOIN cars c ON c.id = p.car_id
      WHERE p.dhash IS NOT NULL AND p.dhash <> ''
      ORDER BY p.car_id, p.position, p.id`,
  );
  // по одному фото на машину (главное)
  const byCar = new Map();
  for (const p of photos) {
    if (!byCar.has(p.car_id)) byCar.set(p.car_id, p);
  }
  const list = [...byCar.values()];

  const exactDhash = new Map();
  const colorGroups = new Map();
  for (const p of list) {
    if (!exactDhash.has(p.dhash)) exactDhash.set(p.dhash, new Map());
    exactDhash.get(p.dhash).set(p.car_id, p.registry_no);
    if (p.color_hash) {
      if (!colorGroups.has(p.color_hash)) colorGroups.set(p.color_hash, new Map());
      colorGroups.get(p.color_hash).set(p.car_id, p.registry_no);
    }
  }
  const exactDhashGroups = [];
  for (const [hash, m] of exactDhash) {
    if (m.size >= 2) exactDhashGroups.push({ hash, cars: [...m].map(([id, registry_no]) => ({ id, registry_no })) });
  }
  const colorGroupsOut = [];
  for (const [hash, m] of colorGroups) {
    if (m.size >= 2) colorGroupsOut.push({ hash, cars: [...m].map(([id, registry_no]) => ({ id, registry_no })) });
  }

  const near = [];
  const seenPairs = new Set();
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const dist = hammingHex(a.dhash, b.dhash);
      if (dist <= threshold) {
        const key = [a.car_id, b.car_id].sort().join('|');
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        near.push({
          distance: dist,
          cars: [{ id: a.car_id, registry_no: a.registry_no }, { id: b.car_id, registry_no: b.registry_no }],
          urls: [a.url, b.url],
        });
      }
    }
  }
  near.sort((a, b) => a.distance - b.distance);

  return {
    threshold,
    total: list.length,
    exactDhash: exactDhashGroups,
    colorGroups: colorGroupsOut,
    nearDhash: near.slice(0, 300),
  };
}

export function findPhotoDuplicates() {
  const cars = all('SELECT * FROM cars ORDER BY year, registry_no').map(carRow);
  const photos = all("SELECT * FROM photos WHERE COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0 ORDER BY car_id, position, id");
  const byCar = new Map();
  for (const p of photos) {
    if (!byCar.has(p.car_id)) byCar.set(p.car_id, []);
    byCar.get(p.car_id).push(p);
  }
  for (const c of cars) c.photos = byCar.get(c.id) || [];

  // 1. Дубликаты внутри одной карточки (повторяющийся URL или phash)
  const within = [];
  for (const c of cars) {
    const urlCounts = new Map();
    const hashCounts = new Map();
    for (const p of c.photos) {
      urlCounts.set(p.url, (urlCounts.get(p.url) || 0) + 1);
      if (p.phash) hashCounts.set(p.phash, (hashCounts.get(p.phash) || 0) + 1);
    }
    const duplicates = [];
    for (const [url, n] of urlCounts) if (n > 1) duplicates.push({ kind: 'url', value: url, count: n });
    for (const [hash, n] of hashCounts) if (n > 1) duplicates.push({ kind: 'phash', value: hash, count: n });
    if (duplicates.length) within.push({ carId: c.id, registryNo: c.registry_no, duplicates });
  }

  // 2. Один и тот же URL фото у разных машин
  const urlMap = new Map();
  for (const c of cars) {
    const seen = new Set();
    for (const p of c.photos) {
      if (seen.has(p.url)) continue;
      seen.add(p.url);
      if (!urlMap.has(p.url)) urlMap.set(p.url, new Map());
      urlMap.get(p.url).set(c.id, c.registry_no);
    }
  }
  const acrossUrl = [];
  for (const [url, m] of urlMap) {
    if (m.size >= 2) acrossUrl.push({ url, cars: [...m].map(([id, registry_no]) => ({ id, registry_no })) });
  }

  // plateCompat: проверка совместимости номеров (как в dupcars)
  function normPlate(s) { return String(s || '').toUpperCase().replace(/[^0-9А-ЯЁІЇ]/g, ''); }
  function plateCompat(a, b) {
    const ca = normPlate(a), cb = normPlate(b);
    if (!ca || !cb) return true; // если у одной нет номера — не блокируем
    if (ca === cb) return true;
    // подстрока
    if (ca.includes(cb) || cb.includes(ca)) return true;
    // перестановка
    if (ca.length === cb.length && [...ca].sort().join('') === [...cb].sort().join('')) return true;
    // lev <= 2
    let prev = Array.from({ length: cb.length + 1 }, (_, i) => i);
    for (let i = 1; i <= ca.length; i++) {
      let cur = [i];
      for (let j = 1; j <= cb.length; j++) {
        const cost = ca[i - 1] === cb[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      prev = cur;
    }
    if (prev[cb.length] <= 2) return true;
    return false;
  }

  // 3. Один и тот же phash у разных машин (точное совпадение)
  const hashMap = new Map();
  for (const c of cars) {
    const seen = new Set();
    for (const p of c.photos) {
      if (!p.phash || seen.has(p.phash)) continue;
      seen.add(p.phash);
      if (!hashMap.has(p.phash)) hashMap.set(p.phash, new Map());
      hashMap.get(p.phash).set(c.id, c.registry_no);
    }
  }
  const acrossPhash = [];
  for (const [hash, m] of hashMap) {
    const carList = [...m];
    // фильтр: показываем группу только если все пары совместимы по номеру
    let ok = true;
    for (let i = 0; i < carList.length && ok; i++) {
      for (let j = i + 1; j < carList.length; j++) {
        const ci = cars.find((x) => x.id === carList[i][0]);
        const cj = cars.find((x) => x.id === carList[j][0]);
        if (!plateCompat(ci?.plate, cj?.plate)) { ok = false; break; }
      }
    }
    if (m.size >= 2 && ok) acrossPhash.push({ hash, cars: carList.map(([id, registry_no]) => ({ id, registry_no })) });
  }

  // 4. Похожие фото по CLIP-эмбеддингам и pHash (рассчитывается scripts/photo-dedup.py)
  let similar = [];
  let withinSimilar = [];
  try {
    const report = JSON.parse(readFileSync(join(ROOT, 'data', 'photo-duplicates.json'), 'utf8'));
    const carPlate = new Map(cars.map((c) => [c.id, c.plate]));
    const rawSimilar = Array.isArray(report.pairs) ? report.pairs : [];
    similar = rawSimilar.filter((pair) => {
      const pa = carPlate.get(pair?.a?.carId);
      const pb = carPlate.get(pair?.b?.carId);
      return plateCompat(pa, pb);
    });
    // withinSimilar (CLIP-похожие фото внутри карточки) — это разные фото,
    // не точные дубликаты; не показываем как дубликаты, чтобы не было шума.
    withinSimilar = [];
  } catch { /* отчёта ещё нет */ }

  return { within, acrossUrl, acrossPhash, withinSimilar, similar };
}

export function mergeCars(keepId, dropId, opts = {}) {
  let keep = getCar(keepId);
  let drop = getCar(dropId);
  if (!keep || !drop) return null;
  // Правило объединения: карточка с Drive2 (drive2) — приоритетная.
  // Если она передана как удаляемая, меняем пары местами: основной остаётся Drive2.
  if (drop.source === 'drive2' && keep.source !== 'drive2') {
    [keep, drop] = [drop, keep];
  }

  const updates = {};
  const changed = [];
  const conflicts = [];
  // Правило объединения номера (ГРЗ): номер с PlatesMania (platesmania)
  // приоритетнее любого другого, кроме вручную введённого (manual/human).
  function platePriority(car) {
    const ps = car.plate_source;
    if (ps === 'manual' || ps === 'human') return 3;
    if (ps === 'platesmania' || car.source === 'platesmania') return 2;
    return 1;
  }
  const keepPlateEmpty = keep.plate === null || keep.plate === undefined || keep.plate === '';
  const dropPlateEmpty = drop.plate === null || drop.plate === undefined || drop.plate === '';
  if (keepPlateEmpty && !dropPlateEmpty) {
    updates.plate = drop.plate;
    const dsrc = drop.plate_source || (drop.source === 'platesmania' ? 'platesmania' : null);
    if (dsrc !== (keep.plate_source ?? null)) updates.plate_source = dsrc;
    changed.push('plate');
    if (Object.prototype.hasOwnProperty.call(updates, 'plate_source')) changed.push('plate_source');
  } else if (!keepPlateEmpty && !dropPlateEmpty && String(keep.plate) !== String(drop.plate)) {
    const kp = platePriority(keep);
    const dp = platePriority(drop);
    if (dp > kp) {
      updates.plate = drop.plate;
      const dsrc = drop.plate_source || (drop.source === 'platesmania' ? 'platesmania' : null);
      updates.plate_source = dsrc;
      changed.push('plate');
      if (dsrc !== (keep.plate_source ?? null)) changed.push('plate_source');
    } else if (kp === dp) {
      conflicts.push({ field: 'plate', keep: keep.plate, drop: drop.plate });
    }
  } else if (!keepPlateEmpty && !dropPlateEmpty && String(keep.plate) === String(drop.plate)) {
    if (platePriority(drop) > platePriority(keep)) {
      const dsrc = drop.plate_source || (drop.source === 'platesmania' ? 'platesmania' : null);
      if (dsrc !== (keep.plate_source ?? null)) {
        updates.plate_source = dsrc;
        changed.push('plate_source');
      }
    }
  }
  // Все поля, которые могут дополнять друг друга при слиянии.
  // (Список расширен: раньше переносились только 7 полей, из-за чего
  // терялись данные о двигателе, цвете, городе, пробеге и т.д.)
  const MERGE_FIELDS = [
    'vin', 'owner', 'source_url', 'color_hex', 'engine_code', 'country',
    'engine_label', 'displacement', 'power', 'fuel', 'transmission', 'drivetrain',
    'body', 'doors', 'build_date', 'series', 'year', 'color_name', 'color_simple',
    'color_source', 'city', 'city_source', 'mileage', 'price', 'currency', 'status',
    'build_date',
  ];
  for (const field of MERGE_FIELDS) {
    const kv = keep[field];
    const dv = drop[field];
    const kEmpty = kv === null || kv === undefined || kv === '';
    const dEmpty = dv === null || dv === undefined || dv === '';
    if (kEmpty && !dEmpty) {
      updates[field] = dv;
      changed.push(field);
    } else if (!kEmpty && !dEmpty && String(kv) !== String(dv)) {
      // конфликт: оба значения есть и они различаются — не перезаписываем,
      // фиксируем для модератора
      conflicts.push({ field, keep: kv, drop: dv });
    }
  }
  // заметки — объединить
  if (drop.notes && (!keep.notes || !keep.notes.includes(drop.notes))) {
    updates.notes = keep.notes ? `${keep.notes}\n\n--- объединено из ${drop.registry_no} ---\n${drop.notes}` : drop.notes;
    changed.push('notes');
  }
  // опции — объединить без дублей
  const feats = new Set([...(keep.features || []), ...(drop.features || [])]);
  if (JSON.stringify([...feats]) !== JSON.stringify(keep.features || [])) {
    updates.features = JSON.stringify([...feats]);
    changed.push('features');
  }
  // объединить источники
  const mergedSrc = [...new Set([...(keep.sources || []), ...(drop.sources || [])])];
  if (JSON.stringify(mergedSrc) !== JSON.stringify(keep.sources || [])) {
    updates.sources = JSON.stringify(mergedSrc);
    changed.push('sources');
  }

  // зафиксировать конфликты данных для модератора (не перезаписывая значения)
  if (conflicts.length) {
    const dropSrc = drop.source || (Array.isArray(drop.sources) ? drop.sources.join(',') : '');
    for (const cf of conflicts) {
      run(
        `INSERT INTO merge_conflicts (car_id, registry_no, field, keep_value, drop_value, drop_registry_no, drop_source, created_at, resolved)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [keep.id, keep.registry_no, cf.field, String(cf.keep), String(cf.drop), drop.registry_no, dropSrc, now()],
      );
    }
    // предупреждение в заметках keep-записи
    const warn = `⚠ Конфликт данных при слиянии с ${drop.registry_no}: ${conflicts.map((c) => `${c.field} (было «${c.keep}», у дубликата «${c.drop}»)`).join('; ')}`;
    const baseNotes = updates.notes || keep.notes;
    updates.notes = baseNotes ? `${baseNotes}\n\n${warn}` : warn;
    changed.push('notes');
  }

  if (Object.keys(updates).length) {
    const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    run(`UPDATE cars SET ${sets}, updated_at = ? WHERE id = ?`, [...Object.values(updates), now(), keep.id]);
    for (const field of changed) {
      logChange({ car_id: keep.id, registry_no: keep.registry_no, action: 'update', field, new_value: updates[field], note: `Слияние с ${drop.registry_no}` });
    }
  }

  // перенести фото без дублей URL
  const known = new Set((keep.photos || []).map((p) => p.url));
  const base = (keep.photos || []).length;
  let idx = base;
  for (const p of drop.photos || []) {
    if (!p.url || known.has(p.url)) continue;
    addPhotoRow(keep.id, { url: p.url, year: p.year, caption: p.caption, kind: p.kind }, idx++);
    known.add(p.url);
  }

  // удалить вторую запись
  run('DELETE FROM photos WHERE car_id = ?', [drop.id]);
  run('DELETE FROM cars WHERE id = ?', [drop.id]);
  logChange({ car_id: drop.id, registry_no: drop.registry_no, action: 'delete', note: `Объединена с ${keep.registry_no}` });

  return getCar(keep.id);
}

/**
 * Ранее объединённые дубликаты: пары из журнала изменений, где удалённая
 * запись помечена «Объединена с RE-…». Нужно для отдельного раздела страницы
 * слияния, чтобы результат прошлых слияний был виден.
 */
export function listMergedCars() {
  const rows = all(
    `SELECT id, ts, registry_no, note FROM changes
      WHERE action = 'delete' AND note LIKE 'Объединена с %'
      ORDER BY id DESC`,
  );
  const cars = new Map(
    all('SELECT id, registry_no, year, body, plate, source, city FROM cars').map((c) => [c.registry_no, c]),
  );
  return rows.map((r) => {
    const keepRegistryNo = String(r.note).replace('Объединена с ', '').trim();
    const keep = cars.get(keepRegistryNo) || null;
    return {
      id: r.id,
      ts: r.ts,
      mergedRegistryNo: r.registry_no,
      keepRegistryNo,
      keepId: keep ? keep.id : null,
      year: keep ? keep.year : null,
      body: keep ? keep.body : null,
      plate: keep ? keep.plate : null,
      source: keep ? keep.source : null,
      city: keep ? keep.city : null,
    };
  });
}

export function findDataLoss() {
  const rows = all('SELECT registry_no, notes, sources, engine_code, engine_label, displacement, power, fuel, transmission, color_name, city FROM cars');
  const out = [];
  for (const r of rows) {
    const reg = r.registry_no, notes = r.notes, src = r.sources, ec = r.engine_code, el = r.engine_label, disp = r.displacement, pow = r.power, fuel = r.fuel, tr = r.transmission, color = r.color_name, city = r.city;
    if (!src) continue;
    let sources;
    try { sources = JSON.parse(src); } catch { continue; }
    if (!Array.isArray(sources) || sources.length <= 1) continue;
    if (!notes) continue;
    const missing = [];
    const engMention = /\d\.\d\s*(?:бензин|дизель)|\d+\s*л\.?\s*с\.?/i.test(notes);
    const hasEngine = !!(ec || el || disp || pow || fuel || tr);
    if (engMention && !hasEngine) missing.push('engine');
    const colorMention = /(белый|чёрный|черный|красный|синий|зелёный|зеленый|жёлтый|желтый|серый|бежевый|коричневый|оранжевый|фиолетовый|голубой)/i.test(notes);
    if (colorMention && !color) missing.push('color');
    const cityMention = /(Ростов|Москва|Санкт|Новосибирск|Екатеринбург|Казань|Нижний|Челябинск|Самара|Омск|Краснодар|Воронеж|Пермь|Волгоград)/i.test(notes);
    if (cityMention && !city) missing.push('city');
    if (missing.length) out.push({ registryNo: reg, sources, missing });
  }
  return out;
}

export function listMergeConflicts(resolved = false) {
  const rows = all(
    `SELECT * FROM merge_conflicts WHERE resolved = ? ORDER BY created_at DESC, id DESC`,
    [resolved ? 1 : 0],
  );
  return rows.map((r) => ({
    id: r.id,
    carId: r.car_id,
    registryNo: r.registry_no,
    field: r.field,
    keepValue: r.keep_value,
    dropValue: r.drop_value,
    dropRegistryNo: r.drop_registry_no,
    dropSource: r.drop_source,
    createdAt: r.created_at,
    resolved: Number(r.resolved) === 1,
    resolution: r.resolution,
  }));
}

export function resolveMergeConflict(id, resolution) {
  run('UPDATE merge_conflicts SET resolved = 1, resolution = ? WHERE id = ?', [resolution || 'resolved', Number(id)]);
  return true;
}

export function dismissDuplicate(a, b) {
  run('INSERT OR IGNORE INTO duplicate_dismissals (a, b) VALUES (?, ?)', [a, b]);
  run('INSERT OR IGNORE INTO duplicate_dismissals (a, b) VALUES (?, ?)', [b, a]);
  return true;
}

/* ---------- фотоархив и справки из открытых источников ---------- */

export function upsertArchivePhoto(photo) {
  run(
    `INSERT INTO archive_photos (key, title, file, page_url, author, license, license_url, series, year, width, height, fetched_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET
       title = excluded.title, file = excluded.file, page_url = excluded.page_url,
       author = excluded.author, license = excluded.license, license_url = excluded.license_url,
       series = excluded.series, year = excluded.year, width = excluded.width, height = excluded.height,
       fetched_at = excluded.fetched_at`,
    [
      photo.key, photo.title, photo.file, photo.page_url ?? null, photo.author ?? null,
      photo.license ?? null, photo.license_url ?? null, photo.series ?? null,
      photo.year ?? null, photo.width ?? null, photo.height ?? null, now(),
    ],
  );
}

export function upsertArchiveFact(fact) {
  run(
    `INSERT INTO archive_facts (lang, title, url, extract, fetched_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(lang, title) DO UPDATE SET
       url = excluded.url, extract = excluded.extract, fetched_at = excluded.fetched_at`,
    [fact.lang, fact.title, fact.url ?? null, fact.extract ?? null, now()],
  );
}

export function archiveData() {
  const photos = all(
    `SELECT * FROM archive_photos
     ORDER BY CASE series WHEN 'E1' THEN 0 WHEN 'E2' THEN 1 ELSE 2 END, year ASC, id ASC`,
  );
  const facts = all(
    `SELECT * FROM archive_facts
     ORDER BY CASE lang WHEN 'ru' THEN 0 WHEN 'en' THEN 1 ELSE 2 END, id ASC`,
  );
  const lastFetched = photos.reduce((max, p) => (p.fetched_at && p.fetched_at > max ? p.fetched_at : max), '');
  return {
    photos,
    facts,
    stats: {
      photos: photos.length,
      bySeries: photos.reduce((acc, p) => {
        const key = p.series || 'E';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {}),
      facts: facts.length,
      lastFetched,
    },
  };
}

export function facets() {
  const colors = all(
    `SELECT color_name AS name, color_hex AS hex, COUNT(*) AS count FROM cars
     WHERE color_name IS NOT NULL GROUP BY color_name ORDER BY count DESC`,
  );
  const colorsSimple = all(
    `SELECT color_simple AS name, NULL AS hex, COUNT(*) AS count FROM cars
     WHERE color_simple IS NOT NULL AND color_simple <> '' GROUP BY color_simple ORDER BY count DESC`,
  );
  const engines = all(
    `SELECT COALESCE(engine_code, engine_label) AS code, engine_label AS label, COUNT(*) AS count
     FROM cars WHERE engine_label IS NOT NULL GROUP BY engine_label ORDER BY count DESC`,
  );
  const bodies = all('SELECT body, COUNT(*) AS count FROM cars GROUP BY body');
  const countries = all(
    `SELECT country, COUNT(*) AS count FROM cars WHERE country IS NOT NULL GROUP BY country ORDER BY count DESC`,
  );
  const years = all('SELECT year, COUNT(*) AS count FROM cars GROUP BY year ORDER BY year');
  return { colors, colorsSimple, engines, bodies, years, countries };
}

export function findDuplicateCandidates() {
  return findCarDuplicates();
}
