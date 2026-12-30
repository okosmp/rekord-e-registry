import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function resolvedPath(p) {
  try { return realpathSync(p); } catch { return resolve(p); }
}

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(here, '..');
export const DATA_DIR = process.env.REKORD_DATA_DIR || join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = process.env.REKORD_DB_PATH
  ? (process.env.REKORD_DB_PATH.startsWith('/') ? process.env.REKORD_DB_PATH : join(ROOT, process.env.REKORD_DB_PATH))
  : join(DATA_DIR, 'rekord-working.db');
export const PRODUCTION_DB_PATH = join(ROOT, 'data', 'rekord.db');
export const isProductionDb = resolvedPath(DB_PATH) === resolvedPath(PRODUCTION_DB_PATH);
export function assertWritable() {
  if (isProductionDb && process.env.REKORD_ALLOW_WRITES !== '1') {
    throw new Error('Запись в production-БД (data/rekord.db) заблокирована. Используйте data/rekord-working.db через REKORD_DB_PATH.');
  }
}
export { DB_PATH };
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 30000;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA wal_autocheckpoint = 1000;');

db.exec(`
CREATE TABLE IF NOT EXISTS cars (
  id TEXT PRIMARY KEY,
  registry_no TEXT UNIQUE NOT NULL,
  series TEXT NOT NULL,
  year INTEGER NOT NULL,
  build_date TEXT,
  body TEXT NOT NULL,
  body_source TEXT DEFAULT 'import',
  doors INTEGER,
  engine_label TEXT,
  engine_code TEXT,
  displacement INTEGER,
  power INTEGER,
  fuel TEXT,
  transmission TEXT,
  drivetrain TEXT,
  color_name TEXT,
  color_hex TEXT,
  country TEXT,
  city TEXT,
  price INTEGER,
  currency TEXT,
  mileage INTEGER,
  status TEXT,
  source TEXT,
  source_url TEXT,
  source_id TEXT,
  vin TEXT,
  plate TEXT,
  owner TEXT,
  notes TEXT,
  features TEXT,
  demo INTEGER DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT,
  year_confidence TEXT DEFAULT 'high'
);

CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  car_id TEXT NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  year INTEGER,
  caption TEXT,
  kind TEXT DEFAULT 'listing',
  position INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  car_id TEXT,
  registry_no TEXT,
  action TEXT NOT NULL,
  field TEXT,
  old_value TEXT,
  new_value TEXT,
  note TEXT
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  trigger TEXT NOT NULL,
  sources TEXT,
  added INTEGER DEFAULT 0,
  updated INTEGER DEFAULT 0,
  skipped INTEGER DEFAULT 0,
  errors INTEGER DEFAULT 0,
  status TEXT DEFAULT 'running',
  log TEXT
);

CREATE INDEX IF NOT EXISTS idx_cars_year ON cars(year);
CREATE INDEX IF NOT EXISTS idx_cars_series ON cars(series);
CREATE INDEX IF NOT EXISTS idx_cars_body ON cars(body);
CREATE INDEX IF NOT EXISTS idx_photos_car ON photos(car_id);

-- Фотоархив модели из Wikimedia Commons: снимки не привязаны к конкретным
-- записям реестра, у каждого хранится автор и лицензия.
CREATE TABLE IF NOT EXISTS archive_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  file TEXT NOT NULL,
  page_url TEXT,
  author TEXT,
  license TEXT,
  license_url TEXT,
  series TEXT,
  year INTEGER,
  width INTEGER,
  height INTEGER,
  fetched_at TEXT NOT NULL
);

-- Краткие справки по поколению из Wikipedia (ru/en/de).
CREATE TABLE IF NOT EXISTS archive_facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lang TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  extract TEXT,
  fetched_at TEXT NOT NULL,
  UNIQUE(lang, title)
);
`);

// Миграция базы, созданной до появления source_id.
const carColumns = db.prepare('PRAGMA table_info(cars)').all().map((c) => c.name);
if (!carColumns.includes('source_id')) {
  db.exec('ALTER TABLE cars ADD COLUMN source_id TEXT;');
}
if (!carColumns.includes('plate')) {
  db.exec('ALTER TABLE cars ADD COLUMN plate TEXT;');
}
if (!carColumns.includes('sources')) {
  db.exec('ALTER TABLE cars ADD COLUMN sources TEXT;');
}
if (!carColumns.includes('color_simple')) {
  db.exec('ALTER TABLE cars ADD COLUMN color_simple TEXT;');
}
if (!carColumns.includes('color_source')) {
  db.exec("ALTER TABLE cars ADD COLUMN color_source TEXT DEFAULT 'manual';");
}
if (!carColumns.includes('city_source')) {
  db.exec("ALTER TABLE cars ADD COLUMN city_source TEXT DEFAULT 'manual';");
}
if (!carColumns.includes('year_confidence')) {
  db.exec("ALTER TABLE cars ADD COLUMN year_confidence TEXT DEFAULT 'high';");
}
if (!carColumns.includes('plate_source')) {
  db.exec("ALTER TABLE cars ADD COLUMN plate_source TEXT;");
}
if (!carColumns.includes('body_source')) {
  db.exec("ALTER TABLE cars ADD COLUMN body_source TEXT DEFAULT 'import';");
}
if (!carColumns.includes('series_source')) {
  db.exec("ALTER TABLE cars ADD COLUMN series_source TEXT DEFAULT 'import';");
}
if (!carColumns.includes('region')) {
  db.exec('ALTER TABLE cars ADD COLUMN region TEXT;');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cars_source_id ON cars(source, source_id) WHERE source_id IS NOT NULL;');
db.exec('CREATE INDEX IF NOT EXISTS idx_cars_plate ON cars(plate);');

// Перцептивный хэш фото: считается scripts/phash.py, нужен для поиска дублей
// по снимкам, когда номера нет (см. server/phash-batch.mjs).
const photoColumns = db.prepare('PRAGMA table_info(photos)').all().map((c) => c.name);
if (!photoColumns.includes('phash')) {
  db.exec('ALTER TABLE photos ADD COLUMN phash TEXT;');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_photos_phash ON photos(phash);');

// CV-признаки фото (dHash, цветовой хэш, число ключевых точек ORB) —
// используются для поиска дубликатов и похожих снимков.
for (const col of ['dhash', 'color_hash']) {
  if (!photoColumns.includes(col)) {
    db.exec(`ALTER TABLE photos ADD COLUMN ${col} TEXT;`);
  }
}
if (!photoColumns.includes('orb_count')) {
  db.exec('ALTER TABLE photos ADD COLUMN orb_count INTEGER;');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_photos_dhash ON photos(dhash);');
db.exec('CREATE INDEX IF NOT EXISTS idx_photos_color_hash ON photos(color_hash);');

// Спорные фото: снимок убран из реестра и ждёт решения пользователя.
// «Мусор» удаляется навсегда, «нужное» возвращается в реестр.
if (!photoColumns.includes('disputed')) {
  db.exec('ALTER TABLE photos ADD COLUMN disputed INTEGER NOT NULL DEFAULT 0;');
}
if (!photoColumns.includes('disputed_reason')) {
  db.exec('ALTER TABLE photos ADD COLUMN disputed_reason TEXT;');
}
if (!photoColumns.includes('disputed_at')) {
  db.exec('ALTER TABLE photos ADD COLUMN disputed_at TEXT;');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_photos_disputed ON photos(disputed);');

// Скрытые фото (дубликаты/мусор) и их причина. Колонки могли отсутствовать
// в старых базах, поэтому добавляем их идемпотентно.
const photoCols2 = db.prepare('PRAGMA table_info(photos)').all().map((c) => c.name);
if (!photoCols2.includes('hidden')) {
  db.exec('ALTER TABLE photos ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;');
}
if (!photoCols2.includes('hidden_reason')) {
  db.exec('ALTER TABLE photos ADD COLUMN hidden_reason TEXT;');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_photos_hidden ON photos(hidden);');

// CV-метаданные фото (угол, тип снимка, источник атрибутов).
if (!photoCols2.includes('angle')) db.exec('ALTER TABLE photos ADD COLUMN angle TEXT;');
if (!photoCols2.includes('angle_conf')) db.exec('ALTER TABLE photos ADD COLUMN angle_conf REAL;');
if (!photoCols2.includes('photo_type')) db.exec('ALTER TABLE photos ADD COLUMN photo_type TEXT;');
if (!photoCols2.includes('photo_type_conf')) db.exec('ALTER TABLE photos ADD COLUMN photo_type_conf REAL;');
if (!photoCols2.includes('attr_source')) db.exec('ALTER TABLE photos ADD COLUMN attr_source TEXT;');

// Ответы пользователя по фото — основа обучения модели «мусорных» снимков.
// URL и phash хранятся в метке, поэтому она остаётся и после удаления фото.
db.exec(`
CREATE TABLE IF NOT EXISTS photo_labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id INTEGER,
  car_id TEXT,
  registry_no TEXT,
  url TEXT NOT NULL,
  phash TEXT,
  label TEXT NOT NULL CHECK(label IN ('junk', 'keep')),
  source TEXT NOT NULL DEFAULT 'user',
  reason TEXT,
  created_at TEXT NOT NULL
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_photo_labels_url ON photo_labels(url);');
db.exec('CREATE INDEX IF NOT EXISTS idx_photo_labels_label ON photo_labels(label);');

// Конфликты данных при слиянии дубликатов: когда у двух записей есть
// разные значения одного и того же поля, слияние НЕ перезаписывает значение,
// а фиксирует конфликт для модератора.
db.exec(`
CREATE TABLE IF NOT EXISTS merge_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  car_id TEXT NOT NULL,
  registry_no TEXT,
  field TEXT NOT NULL,
  keep_value TEXT,
  drop_value TEXT,
  drop_registry_no TEXT,
  drop_source TEXT,
  created_at TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolution TEXT
);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_merge_conflicts_car ON merge_conflicts(car_id);');
db.exec('CREATE INDEX IF NOT EXISTS idx_merge_conflicts_resolved ON merge_conflicts(resolved);');

// Миграция: отметка отменённых правок в журнале.
const changeColumns = db.prepare('PRAGMA table_info(changes)').all().map((c) => c.name);
if (!changeColumns.includes('reverted')) {
  db.exec('ALTER TABLE changes ADD COLUMN reverted INTEGER NOT NULL DEFAULT 0;');
}
if (!changeColumns.includes('batch_id')) {
  db.exec('ALTER TABLE changes ADD COLUMN batch_id TEXT;');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_changes_batch ON changes(batch_id);');

db.exec(`
CREATE TABLE IF NOT EXISTS duplicate_dismissals (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  PRIMARY KEY (a, b)
);
`);

function isBusy(err) {
  const msg = String(err && err.message ? err.message : err);
  return /locked|busy/i.test(msg);
}
function withRetry(fn, attempts = 8) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return fn(); }
    catch (err) {
      last = err;
      if (!isBusy(err) || i === attempts - 1) throw err;
      const wait = 25 * (i + 1);
      const end = Date.now() + wait;
      while (Date.now() < end) { /* spin briefly */ }
    }
  }
  throw last;
}
export const all = (sql, params = []) => withRetry(() => db.prepare(sql).all(...params));
export const get = (sql, params = []) => withRetry(() => db.prepare(sql).get(...params));
export const run = (sql, params = []) => withRetry(() => db.prepare(sql).run(...params));

/** Поля, которые можно писать в cars (защита от произвольных ключей). */
export const CAR_FIELDS = [
  'series', 'year', 'build_date', 'body', 'body_source', 'doors', 'engine_label', 'engine_code',
  'displacement', 'power', 'fuel', 'transmission', 'drivetrain', 'color_name',
  'color_hex', 'color_simple', 'color_source', 'country', 'city', 'city_source', 'region', 'price', 'currency', 'mileage', 'status',
  'source', 'source_url', 'source_id', 'vin', 'plate', 'plate_source', 'owner', 'notes', 'features', 'demo', 'sources', 'year_confidence', 'series_source',
];

export const FIELDS = CAR_FIELDS;

export function logChange(entry) {
  const ts = new Date().toISOString();
  const info = run(
    `INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ts,
      entry.car_id ?? null,
      entry.registry_no ?? null,
      entry.action,
      entry.field ?? null,
      entry.old_value === undefined || entry.old_value === null ? null : String(entry.old_value),
      entry.new_value === undefined || entry.new_value === null ? null : String(entry.new_value),
      entry.note ?? null,
      entry.batch_id ?? null,
    ],
  );
  return info.lastInsertRowid;
}

export function nextRegistryNo(year, series) {
  const prefix = `RE-${year}-`;
  // Номера растут за 999, поэтому сортируем по длине: иначе «RE-1982-999»
  // оказался бы «больше» «RE-1982-1000» и счётчик зацикливался на коллизии.
  const row = get(
    `SELECT registry_no FROM cars WHERE registry_no LIKE ?
     ORDER BY LENGTH(registry_no) DESC, registry_no DESC LIMIT 1`,
    [`${prefix}%`],
  );
  const last = row ? Number.parseInt(String(row.registry_no).slice(prefix.length), 10) : 0;
  const next = Number.isFinite(last) ? last + 1 : 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

export function carRow(row) {
  if (!row) return null;
  return {
    ...row,
    demo: Number(row.demo) === 1,
    features: row.features ? safeJson(row.features, []) : [],
    sources: row.sources ? safeJson(row.sources, null) : (row.source ? [row.source] : []),
    price: row.price === null ? null : Number(row.price),
    mileage: row.mileage === null ? null : Number(row.mileage),
  };
}

function safeJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
