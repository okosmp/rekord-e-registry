import express from 'express';
import { existsSync, readFileSync, mkdirSync, openSync, readdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, all, get, run, db, DB_PATH, assertWritable, isProductionDb, logChange } from './db.mjs';
import {
  listCars, getCar, createCar, updateCar, deleteCar, addPhoto, deletePhoto, updatePhotoAttr,
  stats, facets, recentChanges, archiveData,
  findDuplicateCandidates, mergeCars, dismissDuplicate, findDuplicatesForRecord, listMergedCars,
  findReusedPhotos, findPhotoDuplicates, findCvDuplicates,
  listMergeConflicts, resolveMergeConflict, findDataLoss,
} from './store.mjs';
import {
  MODELS, ENGINES, BODIES, STATUSES, SOURCES, COLORS, TRANSMISSIONS,
  COUNTRIES, CIS_COUNTRIES,
} from './reference.mjs';
import { normalizeRecord } from './importer/normalize.mjs';
import { parseCsv, toCsv } from './importer/csv.mjs';
import { applyRecord } from './store.mjs';
import { runSync, listRuns } from './sync.mjs';
import { sourceStatus, inboxDir } from './importer/sources.mjs';
import { runCollect, COLLECTORS } from './collect.mjs';
import { normalizePlate, findPlates, recognizePlate, plateSearchLinks, canonicalPlate, classifyPlate, formatPlate, regionFromPlate } from './plate.mjs';
import { fetchPhotoBuffer, recognizeColor, recognizeColorLocal } from './collectors/color.mjs';
import { recognizeSeriesLocal, recognizeSeriesByUrlLocal } from './collectors/series.mjs';
import { analyzeVin, auditVins } from './vin.mjs';
import { fetchNomerogramPage } from './collectors/nomerogram.mjs';
import { seedDemo } from './seed.mjs';
import {
  listDisputed, markDisputed, confirmJunk, restorePhotos, listHidden, restoreHidden,
  labelStats, junkModelReport, junkRetrainStatus, startJunkRetrain,
  disputedCandidateStats, manualActionStats,
} from './junk.mjs';
import { autoRecognizeStatus, scheduleAutoRecognize, clearAutoPending } from './auto-recognize.mjs';

import { mskTime } from './msk-time.mjs';

// Все логи сервера пишут время по Москве (UTC+3).
const _log = console.log.bind(console);
const _err = console.error.bind(console);
const _warn = console.warn.bind(console);
console.log = (...a) => _log(`[${mskTime()}]`, ...a);
console.error = (...a) => _err(`[${mskTime()}]`, ...a);
console.warn = (...a) => _warn(`[${mskTime()}]`, ...a);

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '8mb' }));

// Защита production-БД: любой изменяющий запрос блокируется, если выбрана production DB.
app.use((req, res, next) => {
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    try { assertWritable(); }
    catch (err) { return fail(res, 403, err.message); }
  }
  next();
});

const PORT = Number(process.env.PORT || 8787);

// Сервер не должен молча падать от единичной ошибки в фоновой задаче.
process.on('unhandledRejection', (err) => {
  console.error('unhandledRejection:', err && err.stack ? err.stack : err);
});
process.on('uncaughtException', (err) => {
  console.error('uncaughtException:', err && err.stack ? err.stack : err);
});

// Пустая база заполняется демо-набором, чтобы реестр открывался не пустым.
if (process.env.REKORD_NO_SEED !== '1' && stats().total === 0) {
  const added = seedDemo();
  if (added) console.log(`Пустая база: добавлено ${added} демонстрационных записей.`);
}
const NUMERIC = ['year', 'doors', 'displacement', 'power', 'price', 'mileage'];

function coerce(patch) {
  const out = { ...patch };
  for (const key of NUMERIC) {
    if (!(key in out)) continue;
    if (out[key] === '' || out[key] === null || out[key] === undefined) {
      out[key] = null;
      continue;
    }
    const n = Number(String(out[key]).replace(/[^\d.-]/g, ''));
    out[key] = Number.isFinite(n) ? Math.round(n) : null;
  }
  if (typeof out.features === 'string') {
    out.features = out.features.split(/[;,|]/).map((s) => s.trim()).filter(Boolean);
  }
  if (out.demo !== undefined) out.demo = out.demo === true || out.demo === 1 || out.demo === '1';
  return out;
}

function validate(patch, partial = false) {
  const errors = [];
  if (!partial || 'year' in patch) {
    const y = Number(patch.year);
    if (!Number.isInteger(y) || y < 1977 || y > 1987) errors.push('Год выпуска должен быть в диапазоне 1977–1987');
  }
  if (!partial || 'body' in patch) {
    if (!BODIES.some((b) => b.key === patch.body)) errors.push('Неизвестный тип кузова');
  }
  if (!partial || 'series' in patch) {
    if (!['E1', 'E2'].includes(patch.series)) errors.push('Серия должна быть E1 или E2');
  }
  if (patch.price !== undefined && patch.price !== null && patch.price < 0) errors.push('Цена не может быть отрицательной');
  if (patch.mileage !== undefined && patch.mileage !== null && patch.mileage < 0) errors.push('Пробег не может быть отрицательным');
  return errors;
}

const ok = (res, data) => res.json({ ok: true, ...data });
const fail = (res, status, message) => res.status(status).json({ ok: false, error: message });

app.get('/api/health', (_req, res) => {
  const mem = process.memoryUsage();
  return ok(res, {
    status: 'up', cars: stats().total,
    uptimeSec: Math.round(process.uptime()),
    memoryMb: Math.round(mem.rss / 1048576),
  });
});

app.get('/api/bootstrap', (req, res) => {
  const cars = listCars({
    sort: req.query.sort || 'year',
    dir: req.query.dir || 'asc',
  });
  ok(res, {
    cars,
    stats: stats(),
    facets: facets(),
    reference: {
      models: MODELS, engines: ENGINES, bodies: BODIES, statuses: STATUSES,
      sources: SOURCES, colors: COLORS, transmissions: TRANSMISSIONS,
      countries: COUNTRIES, cisCountries: CIS_COUNTRIES,
    },
    syncSources: sourceStatus(),
    inbox: inboxDir(),
  });
});

app.get('/api/cars', (req, res) => {
  const cars = listCars(req.query);
  ok(res, { cars, total: cars.length });
});

app.get('/api/cars/:id', (req, res) => {
  const car = getCar(req.params.id);
  if (!car) return fail(res, 404, 'Машина не найдена');
  return ok(res, { car });
});

app.post('/api/cars', (req, res) => {
  const input = coerce(req.body || {});
  const errors = validate(input, false);
  if (errors.length) return fail(res, 400, errors.join('; '));
  const body = BODIES.find((b) => b.key === input.body);
  const record = {
    ...input,
    doors: input.doors ?? (input.body === 'sedan2' ? 2 : input.body === 'caravan3' ? 3 : input.body === 'caravan5' ? 5 : 4),
    series: input.series || (input.year >= 1983 ? 'E2' : 'E1'),
    drivetrain: input.drivetrain || 'RWD',
    status: input.status || 'unknown',
    source: input.source || 'manual',
    body: body.key,
    photos: Array.isArray(input.photos) ? input.photos : [],
  };
  // Проверка на дубликаты при ручном добавлении: если такая машина уже есть,
  // не создаём новую, а возвращаем список совпадений (force=true — создать всё равно).
  if (!input.force) {
    const dupes = findDuplicatesForRecord(record);
    if (dupes.length) {
      return ok(res, {
        duplicate: true,
        existing: dupes.map((c) => ({
          id: c.id,
          registry_no: c.registry_no,
          year: c.year,
          series: c.series,
          body: c.body,
          engine_label: c.engine_label,
          color_name: c.color_name,
          city: c.city,
          country: c.country,
          plate: c.plate,
          vin: c.vin,
          source: c.source,
          source_url: c.source_url,
          owner: c.owner,
        })),
      });
    }
  }
  const { id, registryNo } = createCar(record, { note: 'Добавлено через форму' });
  return ok(res, { id, registryNo, car: getCar(id) });
});

app.patch('/api/cars/:id', (req, res) => {
  try {
    const input = coerce(req.body || {});
    const errors = validate(input, true);
    if (errors.length) return fail(res, 400, errors.join('; '));
    const batchId = req.body?.batchId ? String(req.body.batchId) : undefined;
    const result = updateCar(req.params.id, input, { note: 'Ручное редактирование', batchId });
    if (!result) return fail(res, 404, 'Машина не найдена');
    return ok(res, { car: result.car, changed: result.changed });
  } catch (err) {
    console.error('PATCH /api/cars/:id error:', err && err.message ? err.message : err);
    return fail(res, 500, err && err.message ? err.message : 'Внутренняя ошибка сервера');
  }
});

app.delete('/api/cars/:id', (req, res) => {
  const deleted = deleteCar(req.params.id);
  if (!deleted) return fail(res, 404, 'Машина не найдена');
  return ok(res, { deleted: true });
});

// Отмена конкретной правки из журнала изменений.
app.post('/api/changes/:id/revert', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return fail(res, 400, 'Некорректный id');
  const ch = get('SELECT * FROM changes WHERE id = ?', [id]);
  if (!ch) return fail(res, 404, 'Запись журнала не найдена');
  if (ch.reverted) return fail(res, 409, 'Эта правка уже отменена');
  if (!ch.car_id) return fail(res, 400, 'Нельзя отменить удаление записи');
  if (!ch.field) return fail(res, 400, 'Нечего отменять');
  const car = getCar(ch.car_id);
  if (!car) return fail(res, 404, 'Машина не найдена');

  const field = ch.field;
  let value = ch.old_value;
  const numFields = ['year', 'doors', 'displacement', 'power', 'mileage', 'price'];
  if (numFields.includes(field)) {
    value = value === null || value === '' ? null : Number(value);
  }
  if (field === 'demo') {
    value = value === '1' || value === 'true' || value === true;
  }
  if (field === 'features' || field === 'sources') {
    try { value = value ? JSON.parse(value) : (field === 'features' ? [] : null); }
    catch { value = field === 'features' ? [] : null; }
  }
  if (field === 'year' && value !== null) {
    // registry_no пересчитается в updateCar
  }

  const result = updateCar(car.id, { [field]: value }, { note: `Отмена правки #${ch.id}` });
  if (!result) return fail(res, 404, 'Машина не найдена');
  run('UPDATE changes SET reverted = 1 WHERE id = ?', [id]);
  return ok(res, { car: result.car, reverted: id });
});

app.post('/api/cars/:id/photos', (req, res) => {
  const { url, year, caption, kind } = req.body || {};
  if (!url || typeof url !== 'string') return fail(res, 400, 'Нужен URL фотографии');
  const car = addPhoto(req.params.id, {
    url: url.trim(),
    year: year ? Number(year) : null,
    caption: caption || null,
    kind: kind || 'user',
  });
  if (!car) return fail(res, 404, 'Машина не найдена');
  return ok(res, { car });
});

// Загрузка фотографии с компьютера пользователя (base64 в JSON).
app.post('/api/cars/:id/photos/upload', (req, res) => {
  try {
    const { image, filename, year, caption, kind } = req.body || {};
    if (!image || typeof image !== 'string') return fail(res, 400, 'Нужно изображение в base64');
    const match = image.match(/^data:image\/(\w+);base64,(.+)$/);
    const ext = match ? (match[1] === 'jpeg' ? 'jpg' : match[1]) : 'jpg';
    const b64 = match ? match[2] : image.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(b64, 'base64');
    if (!buffer.length) return fail(res, 400, 'Пустое изображение');
    const dir = join(ROOT, 'public', 'images', 'uploads');
    mkdirSync(dir, { recursive: true });
    const safeName = (filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
    const fname = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}.${ext}`;
    // ensure extension not duplicated
    const finalName = fname.replace(/\.(jpg|jpeg|png|webp|gif)\.(jpg|jpeg|png|webp|gif)$/i, '.$1');
    writeFileSync(join(dir, finalName), buffer);
    const url = `/images/uploads/${finalName}`;
    const car = addPhoto(req.params.id, {
      url,
      year: year ? Number(year) : null,
      caption: caption || null,
      kind: kind || 'user',
    });
    if (!car) return fail(res, 404, 'Машина не найдена');
    return ok(res, { car, url });
  } catch (err) {
    return fail(res, 500, `Загрузка не удалась: ${err.message}`);
  }
});

app.delete('/api/photos/:id', (req, res) => {
  const deleted = deletePhoto(req.params.id);
  if (!deleted) return fail(res, 404, 'Фотография не найдена');
  return ok(res, { deleted: true });
});

app.post('/api/photos/:id/attr', (req, res) => {
  const row = updatePhotoAttr(req.params.id, req.body || {});
  if (!row) return fail(res, 404, 'Фотография не найдена');
  return ok(res, row);
});

// Очередь «Спорные фото»: фото убрано из реестра, но ещё не удалено.
app.get('/api/photos/disputed', (_req, res) => {
  try {
    const items = listDisputed();
    return ok(res, {
      items, total: items.length, labels: labelStats(), model: junkModelReport(),
      manual: manualActionStats(),
    });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/photos/disputed', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (!ids.length) return fail(res, 400, 'Нужен список ids');
  try {
    const reason = String(req.body?.reason || 'Спорное фото: проверяет пользователь');
    return ok(res, markDisputed(ids, reason));
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/photos/disputed/delete', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (!ids.length) return fail(res, 400, 'Нужен список ids');
  try {
    const result = confirmJunk(ids);
    return ok(res, result);
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/photos/disputed/restore', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (!ids.length) return fail(res, 400, 'Нужен список ids');
  try {
    const result = restorePhotos(ids);
    return ok(res, result);
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/photos/hidden', (_req, res) => {
  try {
    const items = listHidden();
    return ok(res, { items, total: items.length });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/photos/hidden/restore', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : (req.body?.photo_id ? [req.body.photo_id] : []);
  if (!ids.length) return fail(res, 400, 'Нужен список ids');
  try {
    assertWritable();
    return ok(res, restoreHiddenPhotosWithHistory(ids));
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/photo-review/restore-hidden', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : (req.body?.photo_id ? [req.body.photo_id] : []);
  if (!ids.length) return fail(res, 400, 'Нужен photo_id или ids');
  try {
    assertWritable();
    return ok(res, restoreHiddenPhotosWithHistory(ids));
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/photos/disputed/train', (_req, res) => ok(res, junkRetrainStatus()));

app.post('/api/photos/disputed/train', (_req, res) => {
  try {
    const result = startJunkRetrain();
    // Если задача поставлена в очередь во время уже идущего прогона — это не ошибка.
    if (result.queued) return ok(res, result);
    if (!result.started) return fail(res, 409, 'Обучение модели уже идёт');
    return ok(res, result);
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

let junkRecognizeJob = null;
app.post('/api/photos/disputed/recognize', (_req, res) => {
  if (junkRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('junk-recognize');
    const log = openSync(join(ROOT, 'data', 'junk-recognize.log'), 'w');
    const child = spawn('python3', [join(ROOT, 'scratchpad', 'relabel.py'), 'junk', '--recognize-only'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });
    junkRecognizeJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { junkRecognizeJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/photos/disputed/recognize', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'junk-recognize.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!junkRecognizeJob, startedAt: junkRecognizeJob?.startedAt ?? null, pid: junkRecognizeJob?.pid ?? null, log });
});

// Автоматическое распознавание после импорта фото: состояние и ручной запуск.
app.get('/api/recognize/auto', (_req, res) => {
  try {
    return ok(res, autoRecognizeStatus());
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/recognize/auto', (_req, res) => {
  try {
    clearAutoPending();
    scheduleAutoRecognize(null, 'manual');
    return ok(res, { started: true, status: autoRecognizeStatus() });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/history', (req, res) => ok(res, { changes: recentChanges(Number(req.query.limit) || 40) }));

function parseImportPayload(payload, format) {
  const text = String(payload || '').trim();
  if (!text) throw new Error('Пустые данные');
  const kind = format === 'json' || format === 'csv'
    ? format
    : text.startsWith('[') || text.startsWith('{') ? 'json' : 'csv';
  if (kind === 'json') {
    const data = JSON.parse(text);
    if (Array.isArray(data)) return data;
    return data.items || data.cars || data.records || [];
  }
  return parseCsv(text).rows;
}

app.post('/api/import', async (req, res) => {
  try {
    const { payload, format, dryRun = true, note } = req.body || {};
    const rows = parseImportPayload(payload, format);
    if (!Array.isArray(rows)) return fail(res, 400, 'Ожидался массив записей');
    const results = [];
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const row of rows) {
      const { record, errors } = normalizeRecord(row, { source: row.source || 'import' });
      if (errors.length) {
        skipped += 1;
        results.push({ action: 'error', errors });
        continue;
      }
      const result = applyRecord(record, { dryRun: !!dryRun, note: note || 'Ручной импорт' });
      if (result.action === 'created') added += 1;
      else if (result.action === 'updated') updated += 1;
      else skipped += 1;
      results.push({ ...result, year: record.year, body: record.body, engine: record.engine_label });
    }
    return ok(res, { dryRun: !!dryRun, added, updated, skipped, results });
  } catch (err) {
    return fail(res, 400, `Не удалось разобрать данные: ${err.message}`);
  }
});

app.post('/api/sync', async (req, res) => {
  try {
    const { dryRun = false, only = null } = req.body || {};
    const report = await runSync({ trigger: 'manual', dryRun: !!dryRun, only });
    return ok(res, { report });
  } catch (err) {
    return fail(res, 500, `Синхронизация не удалась: ${err.message}`);
  }
});

app.get('/api/sync/runs', (_req, res) => ok(res, { runs: listRuns(20) }));

app.get('/api/archive', (_req, res) => ok(res, archiveData()));

app.get('/api/collect/sources', (_req, res) =>
  ok(res, {
    sources: [
      {
        key: 'cis',
        label: 'Россия и СНГ',
        site: 'https://auto.kufar.by',
        description:
          'Машины из России и СНГ: публичный поиск объявлений Kufar (Беларусь), плюс ручной ' +
          'импорт и ваш прокси/фид для площадок России. Открытого реестра ТС в РФ и СНГ нет.',
      },
      {
        key: 'rdw',
        label: 'RDW Open Data',
        site: 'https://opendata.rdw.nl',
        description: 'Открытый реестр ТС Нидерландов (CC0): реальные машины, дата регистрации, кузов, цвет, мотор.',
      },
      {
        key: 'commons',
        label: 'Wikimedia Commons',
        site: 'https://commons.wikimedia.org',
        description: 'Фотографии модели со свободными лицензиями (CC0 / CC BY / CC BY-SA) вместе с автором.',
      },
      {
        key: 'wikipedia',
        label: 'Wikipedia',
        site: 'https://www.wikipedia.org',
        description: 'Краткая справка по поколению Rekord E на русском, английском и немецком.',
      },
    ],
  }));

app.post('/api/collect', async (req, res) => {
  try {
    const requested = Array.isArray(req.body?.only) ? req.body.only : COLLECTORS;
    const only = requested.filter((key) => COLLECTORS.includes(key));
    if (!only.length) return fail(res, 400, `Неизвестный источник. Доступны: ${COLLECTORS.join(', ')}`);
    const limit = Number(req.body?.limit) > 0 ? Number(req.body.limit) : undefined;
    const report = await runCollect({ only, limit });
    return ok(res, { report });
  } catch (err) {
    return fail(res, 500, `Сбор не удался: ${err.message}`);
  }
});

const EXPORT_COLUMNS = [
  { key: 'registry_no', label: 'registry_no' },
  { key: 'series', label: 'series' },
  { key: 'year', label: 'year' },
  { key: 'body', label: 'body' },
  { key: 'doors', label: 'doors' },
  { key: 'engine_label', label: 'engine' },
  { key: 'engine_code', label: 'engine_code' },
  { key: 'displacement', label: 'cc' },
  { key: 'power', label: 'power' },
  { key: 'fuel', label: 'fuel' },
  { key: 'transmission', label: 'transmission' },
  { key: 'color_name', label: 'color' },
  { key: 'color_hex', label: 'color_hex' },
  { key: 'country', label: 'country' },
  { key: 'city', label: 'city' },
  { key: 'price', label: 'price' },
  { key: 'currency', label: 'currency' },
  { key: 'mileage', label: 'mileage' },
  { key: 'status', label: 'status' },
  { key: 'source', label: 'source' },
  { key: 'source_url', label: 'source_url' },
  { key: 'source_id', label: 'source_id' },
  { key: 'vin', label: 'vin' },
  { key: 'plate', label: 'plate' },
  { key: 'owner', label: 'owner' },
  { key: 'notes', label: 'notes' },
  { key: 'features', label: 'features', get: (r) => (r.features || []).join('; ') },
  { key: 'photos', label: 'photos_count', get: (r) => (r.photos || []).length },
  { key: 'updated_at', label: 'updated_at' },
];

app.post('/api/plate/recognize', async (req, res) => {
  try {
    const { image, hints } = req.body || {};
    if (!image || typeof image !== 'string') return fail(res, 400, 'Нужно изображение в base64');
    const base64 = image.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64, 'base64');
    if (!buffer.length) return fail(res, 400, 'Пустое изображение');
    const result = await recognizePlate(buffer, Array.isArray(hints) ? hints : []);
    return ok(res, { ...result, candidates: result.plates });
  } catch (err) {
    return fail(res, 500, `Распознавание не удалось: ${err.message}`);
  }
});

app.get('/api/vin/decode', (req, res) => {
  const vin = String(req.query.vin || '').trim();
  if (!vin) return fail(res, 400, 'Укажите VIN');
  return ok(res, { result: analyzeVin(vin) });
});

app.get('/api/vin/audit', (_req, res) => {
  try {
    return ok(res, auditVins(listCars({})));
  } catch (err) {
    return fail(res, 500, `Аудит VIN не удался: ${err.message}`);
  }
});

app.post('/api/plate/validate', (req, res) => {
  try {
    const { plate, country: countryHint } = req.body || {};
    const canon = canonicalPlate(plate);
    const country = classifyPlate(canon, countryHint);
    const display = country ? formatPlate(canon) : canon;
    const region = regionFromPlate(plate, countryHint || country);
    return ok(res, { canon, country, display, valid: !!country, region: region ? region.region : null, regionCode: region ? region.code : null });
  } catch (err) {
    return fail(res, 500, `Проверка не удалась: ${err.message}`);
  }
});

app.post('/api/cars/fill-regions', (req, res) => {
  try {
    const cars = listCars({});
    let filled = 0;
    const details = [];
    for (const c of cars) {
      if (c.city && String(c.city).trim()) continue;
      if (!c.plate) continue;
      const r = regionFromPlate(c.plate, c.country);
      if (!r || !r.region) continue;
      updateCar(c.id, { city: r.region, city_source: 'plate' }, { note: `Регион определён по номерному знаку (${r.code})` });
      filled += 1;
      details.push({ id: c.id, registry_no: c.registry_no, plate: c.plate, region: r.region, code: r.code });
    }
    return ok(res, { filled, total: cars.length, details });
  } catch (err) {
    return fail(res, 500, `Заполнение регионов не удалось: ${err.message}`);
  }
});

app.post('/api/cars/:id/recognize-color', async (req, res) => {
  try {
    const car = getCar(req.params.id);
    if (!car) return fail(res, 404, 'Машина не найдена');
    // Ручной цвет не перезаписываем автоматическим распознаванием.
    if ((car.color_source === 'manual' || car.color_source === 'human') && car.color_simple) {
      return ok(res, { car, color: car.color_simple, source: car.color_source });
    }
    const photo = (car.photos || [])[0];
    if (!photo || !photo.url) return fail(res, 400, 'У машины нет фотографий');
    const { buffer, mime } = await fetchPhotoBuffer(photo.url);
    let color = null;
    let source = 'local';
    try {
      if (process.env.OPENAI_API_KEY) {
        color = await recognizeColor(buffer, mime);
        source = 'ai';
      } else {
        throw new Error('OPENAI_API_KEY не задан');
      }
    } catch (e) {
      color = await recognizeColorLocal(buffer, mime);
      source = 'local';
    }
    const result = updateCar(car.id, { color_simple: color, color_source: source }, { note: source === 'ai' ? 'Цвет распознан нейросетью по фото' : 'Цвет распознан локально по фото (OpenCV)' });
    if (!result) return fail(res, 500, 'Не удалось сохранить результат');
    return ok(res, { car: result.car, color, source });
  } catch (err) {
    return fail(res, 500, `Распознавание цвета не удалось: ${err.message}`);
  }
});

let colorRecognizeJob = null;
app.post('/api/color/recognize', (_req, res) => {
  if (colorRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('color-recognize');
    const log = openSync(join(ROOT, 'data', 'color-recognize.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh color --recognize-only'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    colorRecognizeJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { colorRecognizeJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/color/recognize', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'color-recognize.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!colorRecognizeJob, startedAt: colorRecognizeJob?.startedAt ?? null, pid: colorRecognizeJob?.pid ?? null, log });
});

let colorRetrainJob = null;
app.post('/api/color/retrain', (_req, res) => {
  if (colorRetrainJob) return fail(res, 409, 'Переобучение уже идёт');
  try {
    autoBackup('color-retrain');
    const log = openSync(join(ROOT, 'data', 'color-retrain.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh color'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    colorRetrainJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { colorRetrainJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/color/retrain', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'color-retrain.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!colorRetrainJob, startedAt: colorRetrainJob?.startedAt ?? null, pid: colorRetrainJob?.pid ?? null, log });
});

let seriesRecognizeJob = null;
app.post('/api/series/recognize', (_req, res) => {
  if (seriesRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('series-recognize');
    const log = openSync(join(ROOT, 'data', 'series-recognize.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh series --recognize-only'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    seriesRecognizeJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { seriesRecognizeJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/series/recognize', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'series-recognize.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!seriesRecognizeJob, startedAt: seriesRecognizeJob?.startedAt ?? null, pid: seriesRecognizeJob?.pid ?? null, log });
});

let seriesRetrainJob = null;
app.post('/api/series/retrain', (_req, res) => {
  if (seriesRetrainJob) return fail(res, 409, 'Переобучение уже идёт');
  try {
    autoBackup('series-retrain');
    const log = openSync(join(ROOT, 'data', 'series-retrain.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh series'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    seriesRetrainJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { seriesRetrainJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/series/retrain', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'series-retrain.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!seriesRetrainJob, startedAt: seriesRetrainJob?.startedAt ?? null, pid: seriesRetrainJob?.pid ?? null, log });
});

app.get('/api/color/weak', (_req, res) => {
  let report = null;
  try { report = JSON.parse(readFileSync(join(ROOT, 'data', 'recolor-report.json'), 'utf8')); } catch { /* нет отчёта */ }
  const entries = Array.isArray(report?.entries) ? report.entries : [];
  const meta = report?.model && typeof report.model === 'object' ? report.model : null;
  const weak = entries
    .filter((e) => e.status === 'weak')
    .map((e) => ({ registryNo: e.registryNo, before: e.before, pred: e.pred, conf: e.conf }));
  return ok(res, { weak, generatedAt: report?.generatedAt || null, summary: {
    generatedAt: report?.generatedAt || null,
    model: meta?.model || (typeof report?.model === 'string' ? report.model : null),
    evalAcc: meta?.eval_car_level?.acc ?? null,
    prevEvalAcc: meta?.prev_eval_car_level?.acc ?? null,
    evalHumanAcc: meta?.eval_car_level?.human_acc ?? null,
    prevEvalHumanAcc: meta?.prev_eval_car_level?.human_acc ?? null,
    total: report?.total ?? entries.length, changed: report?.changed ?? null,
    same: report?.same ?? null, weak: report?.weak ?? weak.length, noPhoto: report?.noPhoto ?? null,
  } });
});

app.get('/api/series/weak', (_req, res) => {
  let report = null;
  try { report = JSON.parse(readFileSync(join(ROOT, 'data', 'series-report.json'), 'utf8')); } catch { /* нет отчёта */ }
  const entries = Array.isArray(report?.entries) ? report.entries : [];
  const weak = entries.map((e) => ({
    registryNo: e.registryNo, series: e.before, pred: e.pred, conf: e.conf ?? null, reason: e.reason || '',
  }));
  const meta = report?.model && typeof report.model === 'object' ? report.model : null;
  return ok(res, { weak, generatedAt: report?.generatedAt || null, summary: {
    generatedAt: report?.generatedAt || null,
    model: meta?.model || (typeof report?.model === 'string' ? report?.model : null),
    evalAcc: meta?.eval_car_level?.acc ?? null,
    prevEvalAcc: meta?.prev_eval_car_level?.acc ?? null,
    evalHumanAcc: meta?.eval_car_level?.human_acc ?? null,
    prevEvalHumanAcc: meta?.prev_eval_car_level?.human_acc ?? null,
    updated: report?.updated ?? null, weak: report?.weak ?? weak.length,
    noPhoto: report?.noPhoto ?? null, total: entries.length,
  } });
});

function bodyWeakReason(c) {
  const year = Number(c.year);
  const yearConf = c.year_confidence || 'high';
  if (c.body === 'caravan3') return 'редкий 3-дверный универсал';
  if (c.body === 'sedan2' && year >= 1982 && yearConf === 'high') return 'E2 не бывает 2-дверным седаном';
  if (c.body === 'sedan2' && c.doors && Number(c.doors) !== 2) return 'двери не совпадают с кузовом';
  if (c.body === 'sedan4' && c.doors && Number(c.doors) !== 4) return 'двери не совпадают с кузовом';
  if (c.body === 'caravan5' && c.doors && Number(c.doors) !== 5) return 'двери не совпадают с кузовом';
  return null;
}

let bodyRetrainJob = null;
let bodyRecognizeJob = null;
app.post('/api/body/retrain', (_req, res) => {
  if (bodyRetrainJob || bodyRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('body-retrain');
    const log = openSync(join(ROOT, 'data', 'body-retrain.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh body'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    bodyRetrainJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { bodyRetrainJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/body/retrain', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'body-retrain.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!bodyRetrainJob, startedAt: bodyRetrainJob?.startedAt ?? null, pid: bodyRetrainJob?.pid ?? null, log });
});
app.post('/api/body/recognize', (_req, res) => {
  if (bodyRetrainJob || bodyRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('body-recognize');
    const log = openSync(join(ROOT, 'data', 'body-recognize.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh body --recognize-only'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    bodyRecognizeJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { bodyRecognizeJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/body/recognize', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'body-recognize.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!bodyRecognizeJob, startedAt: bodyRecognizeJob?.startedAt ?? null, pid: bodyRecognizeJob?.pid ?? null, log });
});

app.get('/api/body/weak', (_req, res) => {
  const cars = listCars({});
  const byNo = new Map(cars.map((c) => [c.registry_no, c]));
  let report = null;
  try { report = JSON.parse(readFileSync(join(ROOT, 'data', 'body-report.json'), 'utf8')); } catch { /* нет отчёта */ }
  const weak = [];
  const seen = new Set();
  const isLocked = (c) => c.body_source === 'manual' || c.body_source === 'human';
  for (const e of Array.isArray(report?.entries) ? report.entries : []) {
    const car = byNo.get(e.registryNo);
    if (!car || isLocked(car)) continue;
    if (e.status === 'weak' && e.pred) {
      weak.push({
        registryNo: e.registryNo, body: car.body, pred: e.pred, conf: e.conf ?? null,
        reason: `${e.pred} · уверенность ${Math.round((e.conf || 0) * 100)}%`,
      });
      seen.add(e.registryNo);
    } else if (e.status === 'changed' && !e.written && e.pred) {
      weak.push({
        registryNo: e.registryNo, body: car.body, pred: e.pred, conf: e.conf ?? null,
        reason: `модель уверена: ${e.pred} · ${Math.round((e.conf || 0) * 100)}%, не записано`,
      });
      seen.add(e.registryNo);
    }
  }
  for (const c of cars) {
    if (seen.has(c.registry_no) || isLocked(c)) continue;
    const reason = bodyWeakReason(c);
    if (reason) weak.push({ registryNo: c.registry_no, body: c.body, pred: null, conf: null, reason });
  }
  const m = report?.model || null;
  const model = m ? {
    trainedAt: m.trained_at || null,
    features: m.features || null,
    holdout: m.holdout ? { all: m.holdout.all?.acc, human: m.holdout.human?.acc, auto: m.holdout.auto?.acc } : null,
  } : null;
  return ok(res, { weak, generatedAt: report?.generatedAt || null, model, stats: report?.stats || null });
});

app.get('/api/plates/report', (_req, res) => {
  let report = null;
  try { report = JSON.parse(readFileSync(join(ROOT, 'data', 'plate-report.json'), 'utf8')); } catch { /* нет отчёта */ }
  return ok(res, { report });
});

app.get('/api/plates/uncertain', (_req, res) => {
  let report = null;
  try { report = JSON.parse(readFileSync(join(ROOT, 'data', 'plate-report.json'), 'utf8')); } catch { /* нет отчёта */ }
  const entries = Array.isArray(report?.entries) ? report.entries : [];
  const items = entries.filter((e) => {
    if (e.status === 'conflict') return true;
    if (e.status === 'would-write') return true;
    if (e.status === 'written' && (typeof e.crops !== 'number' || e.crops < 2)) return true;
    if (e.status === 'not-recognized' && Array.isArray(e.candidates) && e.candidates.length > 0) return true;
    return false;
  }).map((e) => ({
    ...e,
    country: e.country || e.stages?.country?.country || null,
    template: e.template || e.stages?.type?.template || null,
    typeConfidence: e.stages?.type?.confidence || null,
    countryConfidence: e.stages?.country?.confidence || null,
  }));
  return ok(res, {
    items,
    generatedAt: report?.generatedAt || null,
    partial: !!report?.partial,
    processed: report?.processed || 0,
    total: report?.total || 0,
    written: report?.written || 0,
  });
});

let plateRetrainJob = null;
let plateRecognizeJob = null;
app.post('/api/plate/retrain', (_req, res) => {
  if (plateRetrainJob || plateRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('plate-retrain');
    const log = openSync(join(ROOT, 'data', 'plate-retrain.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && node server/plate-model.mjs train && node server/plate-batch.mjs'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    plateRetrainJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { plateRetrainJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/plates/recognize', (_req, res) => {
  if (plateRetrainJob || plateRecognizeJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('plate-recognize');
    const log = openSync(join(ROOT, 'data', 'plate-recognize.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && node server/plate-batch.mjs'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    plateRecognizeJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { plateRecognizeJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/plate/model', (_req, res) => {
  const readJson = (name) => {
    try { return JSON.parse(readFileSync(join(ROOT, 'data', name), 'utf8')); } catch { return null; }
  };
  const model = readJson('plate-model.json');
  const evalReport = readJson('plate-eval.json');
  const stagesReport = readJson('plate-stages-eval.json');
  return ok(res, {
    stages: stagesReport ? {
      examples: stagesReport.examples,
      detectedPct: stagesReport.stages?.plateDetectedPct ?? 0,
      countryOkPct: stagesReport.stages?.countryOkPct ?? 0,
      templateOkPct: stagesReport.stages?.templateOkPct ?? 0,
      beforePrecisionPct: stagesReport.before?.precisionPct ?? 0,
      afterPrecisionPct: stagesReport.after?.precisionPct ?? 0,
      afterExactPct: stagesReport.after?.exactPct ?? 0,
      highConfidence: stagesReport.after?.highConfidence ?? 0,
      highExact: stagesReport.after?.highExact ?? 0,
    } : null,
    trainedAt: model?.trainedAt ?? null,
    goldExamples: model?.goldExamples ?? 0,
    goldWeighted: model?.goldWeighted ?? 0,
    goldBySource: model?.goldBySource ?? {},
    trainRows: model?.trainRows ?? 0,
    testRows: model?.testRows ?? 0,
    trainRowsByDataset: model?.trainRowsByDataset ?? null,
    confusionPairs: model?.confusionPairs ?? 0,
    templates: model?.templateHits ?? {},
    templatesCount: model?.templates ?? Object.keys(model?.templateHits ?? {}).length,
    dataset: evalReport?.dataset ?? null,
    before: evalReport?.before ?? null,
    after: evalReport?.after ?? null,
    examples: evalReport?.examples ?? 0,
    byCountry: evalReport?.byCountry ?? {},
    byTemplate: evalReport?.byTemplate ?? {},
    byDataset: evalReport?.byDataset ?? null,
  });
});

function tailPlateLog(fileName) {
  let lines = [];
  try { lines = readFileSync(join(ROOT, 'data', fileName), 'utf8').split('\n'); } catch { return ''; }
  // Убираем технический шум OCR, оставляем шаги обучения, прогресс и итоги.
  const clean = lines.filter((l) => l.trim() && ! /^(Estimating resolution|Image too small|Line cannot be recognized|Detected \d+ diacritics|Warning)/.test(l.trim()));
  return clean.slice(-60).join('\n');
}

app.get('/api/plate/retrain', (_req, res) => {
  const log = tailPlateLog('plate-retrain.log');
  return ok(res, { running: !!plateRetrainJob, startedAt: plateRetrainJob?.startedAt ?? null, pid: plateRetrainJob?.pid ?? null, log });
});
app.get('/api/plates/recognize', (_req, res) => {
  const log = tailPlateLog('plate-recognize.log');
  return ok(res, { running: !!plateRecognizeJob, startedAt: plateRecognizeJob?.startedAt ?? null, pid: plateRecognizeJob?.pid ?? null, log });
});

app.get('/api/plate/lookup', (req, res) => {
  const plate = normalizePlate(req.query.plate);
  if (!plate) return fail(res, 400, 'Укажите номер');
  const cars = listCars({}).filter((c) => c.plate && normalizePlate(c.plate) === plate);
  return ok(res, {
    plate,
    cars,
    links: plateSearchLinks(plate),
  });
});

let photoAttrJob = null;
app.post('/api/photos/attr/run', (_req, res) => {
  if (photoAttrJob) return fail(res, 409, 'Распознавание уже идёт');
  try {
    autoBackup('photoattr-run');
    const log = openSync(join(ROOT, 'data', 'photoattr-run.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh photoattr --recognize-only'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    photoAttrJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { photoAttrJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/photos/attr/run', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'photoattr-run.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!photoAttrJob, startedAt: photoAttrJob?.startedAt ?? null, pid: photoAttrJob?.pid ?? null, log });
});

let photoAttrRetrainJob = null;
app.post('/api/photos/attr/retrain', (_req, res) => {
  if (photoAttrRetrainJob) return fail(res, 409, 'Переобучение уже идёт');
  try {
    autoBackup('photoattr-retrain');
    const log = openSync(join(ROOT, 'data', 'photoattr-retrain.log'), 'w');
    const child = spawn('sh', ['-c', 'cd ' + ROOT + ' && sh scratchpad/recheck_run.sh photoattr'], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', log, log],
    });
    photoAttrRetrainJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { photoAttrRetrainJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});
app.get('/api/photos/attr/retrain', (_req, res) => {
  let log = '';
  try { log = readFileSync(join(ROOT, 'data', 'photoattr-retrain.log'), 'utf8').split('\n').slice(-20).join('\n'); } catch { /* нет лога */ }
  return ok(res, { running: !!photoAttrRetrainJob, startedAt: photoAttrRetrainJob?.startedAt ?? null, pid: photoAttrRetrainJob?.pid ?? null, log });
});

app.get('/api/photos/attr/report', (_req, res) => {
  let report = null;
  try { report = JSON.parse(readFileSync(join(ROOT, 'data', 'photo-attr-report.json'), 'utf8')); } catch { /* нет отчёта */ }
  return ok(res, {
    weak: Array.isArray(report?.weak) ? report.weak : [],
    weakCount: report?.weakCount || 0,
    generatedAt: report?.generatedAt || null,
    evalOnHuman: report?.evalOnHuman || null,
    knnEval: report?.knnEval || null,
    angleCounts: report?.angle_counts || null,
  });
});

app.get('/api/photos/reused', (_req, res) => {
  try {
    return ok(res, { groups: findReusedPhotos(3) });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/duplicates', (_req, res) => {
  try {
    return ok(res, { groups: findDuplicateCandidates() });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/duplicates/merged', (_req, res) => {
  try {
    return ok(res, { merged: listMergedCars() });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/cars/:id/duplicates', (req, res) => {
  try {
    const id = req.params.id;
    const allGroups = findDuplicateCandidates();
    const groups = allGroups.filter((g) => (g.cars || []).some((c) => c.id === id));
    return ok(res, { groups });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/duplicates/merge', (req, res) => {
  const { keep, drop } = req.body || {};
  if (!keep || !drop) return fail(res, 400, 'Нужны keep и drop');
  if (keep === drop) return fail(res, 400, 'Одна и та же запись');
  const car = mergeCars(keep, drop);
  if (!car) return fail(res, 404, 'Запись не найдена');
  return ok(res, { car });
});

app.post('/api/duplicates/dismiss', (req, res) => {
  const { a, b } = req.body || {};
  if (!a || !b) return fail(res, 400, 'Нужны a и b');
  dismissDuplicate(a, b);
  return ok(res, { ok: true });
});

app.get('/api/photos/duplicates', (_req, res) => {
  try {
    return ok(res, findPhotoDuplicates());
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/photos/cv-duplicates', (req, res) => {
  const threshold = Number(req.query.threshold) || 10;
  try {
    return ok(res, findCvDuplicates(threshold));
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/conflicts', (req, res) => {
  const resolved = req.query.resolved === '1' || req.query.resolved === 'true';
  try {
    return ok(res, { conflicts: listMergeConflicts(resolved) });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/conflicts/:id/resolve', (req, res) => {
  const { resolution } = req.body || {};
  try {
    resolveMergeConflict(req.params.id, resolution);
    return ok(res, { ok: true });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.get('/api/data-loss', (_req, res) => {
  try {
    return ok(res, { items: findDataLoss() });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/nomerogram/fetch', async (req, res) => {
  const { url } = req.body || {};
  if (!url || typeof url !== 'string') return fail(res, 400, 'Нужен URL страницы Номерограма');
  try {
    const data = await fetchNomerogramPage(url);
    if (!data.ok) return fail(res, 502, data.error || 'Не удалось загрузить страницу');
    // match car by plate
    let car = null;
    if (data.plate) {
      const cars = listCars({}).filter((c) => c.plate && normalizePlate(c.plate) === data.plate);
      car = cars[0] || null;
    }
    return ok(res, { ...data, carId: car ? car.id : null, registryNo: car ? car.registry_no : null });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/nomerogram/import', async (req, res) => {
  const { url, carId, plate } = req.body || {};
  if (!url && !carId && !plate) return fail(res, 400, 'Нужен url или carId/plate');
  try {
    let data = null;
    if (url) {
      data = await fetchNomerogramPage(url);
      if (!data.ok) return fail(res, 502, data.error || 'Не удалось загрузить страницу');
    }
    const targetPlate = normalizePlate(plate || (data && data.plate) || '');
    let car = null;
    if (carId) car = getCar(carId);
    if (!car && targetPlate) {
      const cars = listCars({}).filter((c) => c.plate && normalizePlate(c.plate) === targetPlate);
      car = cars[0] || null;
    }
    if (!car) return fail(res, 404, 'Машина не найдена по номеру/ID. Укажите carId.');
    const photos = (data && data.photos) || (Array.isArray(req.body?.photos) ? req.body.photos : []);
    let added = 0;
    for (const u of photos) {
      try { await addPhoto(car.id, { url: u, year: null, caption: 'Nomerogram.ru' }); added++; } catch (e) { /* skip dup */ }
    }
    // save source url in notes? no. Update source? keep.
    return ok(res, { car: getCar(car.id), added, plate: targetPlate || car.plate, photoCount: photos.length });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/nomerogram/import-photos', async (req, res) => {
  const { carId, plate, photos } = req.body || {};
  if (!Array.isArray(photos) || photos.length === 0) return fail(res, 400, 'Нужен массив photos');
  let car = null;
  if (carId) car = getCar(carId);
  if (!car && plate) {
    const np = normalizePlate(plate);
    const cars = listCars({}).filter((c) => c.plate && normalizePlate(c.plate) === np);
    car = cars[0] || null;
  }
  if (!car) return fail(res, 404, 'Машина не найдена');
  let added = 0;
  for (const item of photos) {
    const url = typeof item === 'string' ? item : item?.url;
    if (!url) continue;
    const year = typeof item === 'object' ? (item.year ?? null) : null;
    try { await addPhoto(car.id, { url, year, caption: item?.caption || 'Nomerogram.ru' }); added++; } catch (e) { /* skip */ }
  }
  return ok(res, { car: getCar(car.id), added });
});

// Пакетный сбор Номерограма по всем госномерам реестра.
const NG_DIR = join(ROOT, 'data');
const NG_REPORT = join(NG_DIR, 'nomerogram-report.json');
const NG_SEARCH = join(NG_DIR, 'nomerogram-search.json');
const NG_LOG = join(NG_DIR, 'cache', 'nomerogram-job.log');
let nomerogramJob = null;

function readJsonFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

app.get('/api/nomerogram/batch', (_req, res) => {
  const report = readJsonFile(NG_REPORT);
  const search = readJsonFile(NG_SEARCH);
  let log = '';
  try { log = readFileSync(NG_LOG, 'utf8').split('\n').slice(-20).join('\n'); } catch { /* лога нет */ }
  return ok(res, {
    report,
    search: search ? { checked: search.checked, method: search.method, generatedAt: search.generatedAt } : null,
    job: { running: !!nomerogramJob, startedAt: nomerogramJob?.startedAt ?? null, pid: nomerogramJob?.pid ?? null },
    log,
  });
});

app.post('/api/nomerogram/batch', (req, res) => {
  if (nomerogramJob) return fail(res, 409, 'Сбор уже идёт');
  const args = ['server/nomerogram-batch.mjs'];
  const limit = Number(req.body?.limit);
  if (Number.isFinite(limit) && limit > 0) args.push(`--limit=${Math.floor(limit)}`);
  if (req.body?.importOnly) args.push('--import-only');
  if (req.body?.noImport) args.push('--no-import');
  try {
    mkdirSync(join(NG_DIR, 'cache'), { recursive: true });
    const out = openSync(NG_LOG, 'w');
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', out, out],
    });
    nomerogramJob = { startedAt: new Date().toISOString(), pid: child.pid };
    child.on('exit', () => { nomerogramJob = null; });
    child.unref();
    return ok(res, { started: true, pid: child.pid });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

// Пакеты массовых правок: список и откат.
app.get('/api/batches', (_req, res) => {
  try {
    const rows = all(
      `SELECT batch_id AS id, MIN(ts) AS ts, COUNT(*) AS changes, COUNT(DISTINCT car_id) AS cars,
              GROUP_CONCAT(DISTINCT field) AS fields,
              SUM(CASE WHEN reverted = 0 THEN 1 ELSE 0 END) AS pending
       FROM changes WHERE batch_id IS NOT NULL GROUP BY batch_id ORDER BY MAX(id) DESC LIMIT 50`,
    );
    const batches = rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      changes: Number(r.changes || 0),
      cars: Number(r.cars || 0),
      fields: r.fields ? String(r.fields).split(',').filter(Boolean) : [],
      pending: Number(r.pending || 0),
      reverted: Number(r.pending || 0) === 0,
    }));
    return ok(res, { batches });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/batches/:id/revert', (req, res) => {
  const id = String(req.params.id);
  try {
    const rows = all('SELECT * FROM changes WHERE batch_id = ? ORDER BY id ASC', [id]);
    if (!rows.length) return fail(res, 404, 'Пакет не найден');
    const byCar = new Map();
    for (const ch of rows) {
      if (ch.reverted) continue;
      if (!ch.car_id) continue;
      if (!byCar.has(ch.car_id)) byCar.set(ch.car_id, []);
      byCar.get(ch.car_id).push(ch);
    }
    const convert = (field, raw) => {
      if (raw === null || raw === undefined) return null;
      const numFields = ['year', 'doors', 'displacement', 'power', 'mileage', 'price'];
      if (numFields.includes(field)) return raw === '' ? null : Number(raw);
      if (field === 'demo') return raw === '1' || raw === 'true' || raw === true ? 1 : 0;
      return raw;
    };
    let revertedCars = 0;
    let revertedFields = 0;
    for (const [carId, chs] of byCar) {
      const exists = get('SELECT id FROM cars WHERE id = ?', [carId]);
      if (!exists) continue;
      const updates = {};
      for (const ch of chs) {
        if (!ch.field) continue;
        updates[ch.field] = convert(ch.field, ch.old_value);
      }
      if (!Object.keys(updates).length) continue;
      const sets = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
      run(`UPDATE cars SET ${sets}, updated_at = ? WHERE id = ?`, [
        ...Object.values(updates),
        new Date().toISOString(),
        carId,
      ]);
      revertedCars += 1;
      revertedFields += Object.keys(updates).length;
    }
    run('UPDATE changes SET reverted = 1 WHERE batch_id = ?', [id]);
    return ok(res, { revertedCars, revertedFields });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

// Резервные копии SQLite: список и создание.
const BACKUP_DIR = join(ROOT, 'data', 'backups');

function autoBackup(label) {
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = join(BACKUP_DIR, `auto-${label}-${stamp}.db`);
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return dest.split('/').pop();
  } catch (err) {
    console.error('autoBackup failed:', err.message);
    return null;
  }
}
app.get('/api/backups', (_req, res) => {
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const files = readdirSync(BACKUP_DIR)
      .filter((name) => name.endsWith('.db'))
      .map((name) => {
        const st = statSync(join(BACKUP_DIR, name));
        return { name, size: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
    return ok(res, { files });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

app.post('/api/backups', (_req, res) => {
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = join(BACKUP_DIR, `rekord-${stamp}.db`);
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return ok(res, { file: dest.split('/').pop() });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

// Проверка целостности SQLite-базы.
app.get('/api/db/integrity', (_req, res) => {
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    const result = row?.integrity_check ?? row?.['integrity_check'] ?? 'unknown';
    const okFlag = String(result).toLowerCase() === 'ok';
    let counts = {};
    try {
      counts = {
        cars: db.prepare('SELECT COUNT(*) AS n FROM cars').get()?.n ?? 0,
        photos: db.prepare('SELECT COUNT(*) AS n FROM photos').get()?.n ?? 0,
      };
    } catch {}
    return ok(res, { ok: okFlag, result: String(result), counts });
  } catch (err) {
    return fail(res, 500, err.message);
  }
});

// Живой статус починки реестра.
app.get('/api/repair-status', (_req, res) => {
  const readJsonl = (p) => {
    try {
      return readFileSync(join(ROOT, p), 'utf8').trim().split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  };
  const reassign = readJsonl('data/reassign-log.jsonl');
  const phashFix = readJsonl('data/phash-fix-log.jsonl');
  const scanRows = readJsonl('data/pm-all-local-report.jsonl');
  const scanMatch = scanRows.filter((r) => r.status === 'match').length;
  const scanMismatch = scanRows.filter((r) => r.status === 'mismatch').length;
  const scanNoRead = scanRows.filter((r) => r.status === 'no-plate-read').length;
  const remotePhotos = db.prepare("SELECT COUNT(*) AS n FROM photos WHERE url LIKE 'http%'").get()?.n ?? 0;
  const totalPhotos = db.prepare('SELECT COUNT(*) AS n FROM photos').get()?.n ?? 0;
  // scan progress from log tail
  let scanProgress = { checked: scanRows.length, total: 7598 };
  try {
    const log = readFileSync('/tmp/pm-all-scan.log', 'utf8').trim().split('\n').filter(Boolean);
    const last = log[log.length - 1] || '';
    const m = last.match(/progress (\d+)\/(\d+)/);
    if (m) { scanProgress.checked = Number(m[1]); scanProgress.total = Number(m[2]); }
  } catch {}
  // download progress
  let downloadProgress = { done: 0, total: 5474 };
  try {
    const log = readFileSync('/tmp/dl-all.log', 'utf8').trim().split('\n').filter(Boolean);
    const last = log[log.length - 1] || '';
    const m = last.match(/progress (\d+) ok/);
    if (m) downloadProgress.done = Number(m[1]);
  } catch {}
  // recent fixes with links
  const recentReassign = reassign.slice(-20).reverse().map((r) => {
    const c = db.prepare('SELECT registry_no, plate FROM cars WHERE id=?').get(r.to_car);
    return { type: 'reassign', photo_id: r.photo_id, car_id: r.to_car, registry_no: c?.registry_no, plate: c?.plate, photo_url: `/images/` };
  });
  let queueCount = 0;
  try {
    const q = JSON.parse(readFileSync(join(ROOT,'data','review-queue.json'),'utf8'));
    let reviewed = new Set();
    try { reviewed = new Set(JSON.parse(readFileSync(join(ROOT,'data','reviewed-photos.json'),'utf8'))); } catch {}
    queueCount = q.filter(x=>!reviewed.has(x.photo_id)).length;
  } catch {}
  return ok(res, {
    scan: { checked: scanProgress.checked, total: scanProgress.total, match: scanMatch, mismatch: scanMismatch, noRead: scanNoRead },
    reassign: { count: reassign.length, recent: reassign.slice(-30).reverse() },
    phash: { count: phashFix.length, recent: phashFix.slice(-20).reverse() },
    download: { remaining: remotePhotos, total: downloadProgress.total, done: downloadProgress.done },
    queue: { count: queueCount },
    counts: { cars: db.prepare('SELECT COUNT(*) AS n FROM cars').get()?.n ?? 0, photos: totalPhotos },
  });
});

// Очередь ручной проверки привязки фото.
function loadRepairQueue() {
  let queue = [];
  try { queue = JSON.parse(readFileSync(join(ROOT, 'data', 'review-queue.json'), 'utf8')); } catch { queue = []; }
  let reviewed = new Set();
  try { reviewed = new Set(JSON.parse(readFileSync(join(ROOT, 'data', 'reviewed-photos.json'), 'utf8'))); } catch {}
  return { queue: queue.filter(q => !reviewed.has(q.photo_id)), reviewedCount: reviewed.size };
}

app.get('/api/repair-queue', (_req, res) => {
  try {
    const { queue, reviewedCount } = loadRepairQueue();
    return ok(res, { items: queue, reviewed: reviewedCount });
  } catch (err) { return fail(res, 500, err.message); }
});

// Подозрительные фото: объединяет очередь OCR-несовпадений и фото, помеченные как спорные по причине несовпадения.
// Добавляет признаки распознавания (ракурс, тип, цвет карточки, кузов, серия, номер).
app.get('/api/suspicious-photos', (_req, res) => {
  try {
    const { queue, reviewedCount } = loadRepairQueue();
    // Обогащаем признаками фото из БД.
    const ids = queue.map(q => Number(q.photo_id)).filter(Boolean);
    const byId = new Map();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = all(`SELECT p.id, p.angle, p.angle_conf, p.photo_type, p.photo_type_conf, p.hidden, p.disputed,
        c.series, c.body, c.color_name, c.color_simple, c.plate as car_plate, c.registry_no as car_registry_no
        FROM photos p LEFT JOIN cars c ON c.id = p.car_id WHERE p.id IN (${chunk.map(()=>'?').join(',')})`, chunk);
      for (const r of rows) byId.set(r.id, r);
    }
    const items = queue.map(q => {
      const meta = byId.get(Number(q.photo_id)) || null;
      return {
        ...q,
        photo_angle: meta?.angle || null,
        photo_angle_conf: meta?.angle_conf ?? null,
        photo_type: meta?.photo_type || null,
        photo_type_conf: meta?.photo_type_conf ?? null,
        car_series: meta?.series || null,
        car_body: meta?.body || null,
        car_color: meta?.color_name || meta?.color_simple || null,
        car_plate_now: meta?.car_plate || q.card_plate || null,
      };
    });
    // Фото, помеченные спорными по причине несовпадения/переноса (видны в disputed).
    const disputedMismatch = all(`SELECT p.id as photo_id, p.car_id, c.registry_no, c.plate as card_plate, p.url as photo_url,
        p.disputed_reason, p.angle as photo_angle, p.photo_type, c.series as car_series, c.body as car_body,
        c.color_name as car_color
      FROM photos p LEFT JOIN cars c ON c.id = p.car_id
      WHERE p.disputed = 1 AND (
        p.disputed_reason LIKE '%несовпад%' OR p.disputed_reason LIKE '%mismatch%' OR p.disputed_reason LIKE '%OCR%'
        OR p.disputed_reason LIKE '%перенос%' OR p.disputed_reason LIKE '%чуж%' OR p.disputed_reason LIKE '%другая машина%'
      )
      ORDER BY p.id DESC LIMIT 500`);
    return ok(res, { items, reviewed: reviewedCount, total: items.length, disputedMismatch });
  } catch (err) { return fail(res, 500, err.message); }
});

// Поиск карточек для ручного переноса (подсказки).
app.get('/api/cars-search', (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return ok(res, { items: [] });
    const norm = (v) => String(v || '').toUpperCase().replace(/\s+/g, '').replace(/[A-Z]/g, (ch) => ({
      A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х',
    }[ch] || ch));
    const qn = norm(q);
    const ql = q.toLowerCase();
    const rows = all('SELECT id, registry_no, plate, year, series, body, color_name, city FROM cars ORDER BY registry_no DESC LIMIT 5000');
    const items = rows.filter((c) => {
      const hay = [c.registry_no, c.plate, c.city, c.color_name].map(v => String(v||'').toLowerCase()).join(' ');
      if (hay.includes(ql)) return true;
      const pn = norm(c.plate);
      return qn.length >= 3 && pn && pn.includes(qn);
    }).slice(0, 20).map((c) => ({
      id: c.id, registry_no: c.registry_no, plate: c.plate || '', year: c.year,
      series: c.series, body: c.body, color: c.color_name || '', city: c.city || '',
    }));
    return ok(res, { items });
  } catch (err) { return fail(res, 500, err.message); }
});

app.post('/api/repair/move', (req, res) => {
  const { photo_id, to_car } = req.body || {};
  if (!photo_id || !to_car) return fail(res, 400, 'Нужны photo_id и to_car');
  try {
    assertWritable();
    const pid = Number(photo_id);
    if (!Number.isFinite(pid)) return fail(res, 400, 'Некорректный photo_id');
    const photo = get('SELECT id, car_id, hidden, hidden_reason, disputed, disputed_reason FROM photos WHERE id = ?', [pid]);
    if (!photo) return fail(res, 404, 'Фото не найдено');
    if (Number(photo.hidden) === 1 || Number(photo.disputed) === 1) {
      return fail(res, 409, 'Нельзя переносить скрытое или спорное фото без восстановления');
    }
    const target = get('SELECT id, registry_no FROM cars WHERE id = ?', [to_car]);
    if (!target) return fail(res, 404, 'Целевая карточка не найдена');
    if (String(photo.car_id) === String(to_car)) return fail(res, 409, 'Перенос в ту же карточку запрещён');
    run('BEGIN IMMEDIATE');
    run('UPDATE photos SET car_id = ? WHERE id = ?', [to_car, pid]);
    logChange({ car_id: to_car, action: 'photo_move', field: 'car_id', old_value: photo.car_id, new_value: to_car, note: `Ручной перенос фото #${pid}` });
    run('COMMIT');
    const reviewedIds = new Set(readReviewedPhotoIds().map(Number));
    const prevReviewed = reviewedIds.has(pid);
    appendFileSync(join(ROOT, 'data', 'reassign-log.jsonl'), JSON.stringify({ photo_id: pid, from_car: photo.car_id, to_car, method: 'manual-review', ts: new Date().toISOString() }) + '\n');
    const rp = join(ROOT, 'data', 'reviewed-photos.json');
    let reviewed = [];
    try { reviewed = JSON.parse(readFileSync(rp, 'utf8')); } catch {}
    if (!reviewed.includes(pid)) reviewed.push(pid);
    writeFileSync(rp, JSON.stringify(reviewed));
    appendPhotoReviewDecision({ id: Date.now(), ts: new Date().toISOString(), action: 'move', photo_id: pid, from_car: photo.car_id, to_car, target_car: to_car, undo: { type: 'move', photo_id: pid, from_car: photo.car_id, to_car, prev: { reviewed: prevReviewed, hidden: Number(photo.hidden || 0) === 1, hidden_reason: photo.hidden_reason || null, disputed: Number(photo.disputed || 0) === 1, disputed_reason: photo.disputed_reason || null, car_id: photo.car_id || null } } });
    return ok(res, { ok: true, photo_id: pid, from_car: photo.car_id, to_car, target_registry_no: target.registry_no });
  } catch (err) {
    try { run('ROLLBACK'); } catch {}
    return fail(res, 500, err.message);
  }
});

app.post('/api/repair/dismiss', (req, res) => {
  const { photo_id } = req.body || {};
  if (!photo_id) return fail(res, 400, 'Нужен photo_id');
  try {
    assertWritable();
    const pid = Number(photo_id);
    if (!Number.isFinite(pid)) return fail(res, 400, 'Некорректный photo_id');
    const photo = get('SELECT id FROM photos WHERE id = ?', [pid]);
    if (!photo) return fail(res, 404, 'Фото не найдено');
    const rp = join(ROOT, 'data', 'reviewed-photos.json');
    let reviewed = [];
    try { reviewed = JSON.parse(readFileSync(rp, 'utf8')); } catch {}
    if (!reviewed.includes(pid)) reviewed.push(pid);
    writeFileSync(rp, JSON.stringify(reviewed));
    logChange({ action: 'photo_review_dismiss', note: `Фото #${pid} отмечено проверенным` });
    return ok(res, { ok: true, photo_id: pid });
  } catch (err) { return fail(res, 500, err.message); }
});

function readReviewedPhotoIds() {
  try { return JSON.parse(readFileSync(join(ROOT, 'data', 'reviewed-photos.json'), 'utf8')); } catch { return []; }
}
function lastActionablePhotoReviewDecision(decisions) {
  for (let i = decisions.length - 1; i >= 0; i--) {
    const d = decisions[i];
    if (!d || d.action === 'undo' || d.reverted) continue;
    return d;
  }
  return null;
}
function restoreHiddenPhotosWithHistory(ids) {
  assertWritable();
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))];
  const reviewedIds = new Set(readReviewedPhotoIds().map(Number));
  let restored = 0;
  let skipped = 0;
  const restoredIds = [];
  for (const id of list) {
    const photo = get('SELECT id, car_id, hidden, hidden_reason, disputed, disputed_reason FROM photos WHERE id = ?', [id]);
    if (!photo || Number(photo.hidden) !== 1) { skipped += 1; continue; }
    const prev = {
      reviewed: reviewedIds.has(id),
      hidden: true,
      hidden_reason: photo.hidden_reason || null,
      disputed: Number(photo.disputed || 0) === 1,
      disputed_reason: photo.disputed_reason || null,
      car_id: photo.car_id || null,
    };
    run('UPDATE photos SET hidden = 0, hidden_reason = NULL WHERE id = ?', [id]);
    appendPhotoReviewDecision({
      id: Date.now() + restored,
      ts: new Date().toISOString(),
      action: 'restore_hidden',
      photo_id: id,
      undo: { type: 'restore_hidden', photo_id: id, prev },
    });
    logChange({ action: 'photo_review_restore_hidden', note: `Фото #${id}: восстановлено из скрытых (было: ${prev.hidden_reason || '—'})` });
    restored += 1;
    restoredIds.push(id);
  }
  return { restored, skipped, ids: restoredIds };
}
function readPhotoReviewDecisions() {
  try {
    return readFileSync(join(ROOT, 'data', 'photo-review-decisions.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}
function appendPhotoReviewDecision(entry) {
  appendFileSync(join(ROOT, 'data', 'photo-review-decisions.jsonl'), JSON.stringify(entry) + '\n');
}
function enrichPhotoRow(p) {
  const row = get(`SELECT p.id, p.car_id, p.url, p.caption, p.kind, p.position, p.hidden, p.hidden_reason,
    p.disputed, p.disputed_reason, c.registry_no, c.plate, c.year, c.series, c.body,
    c.color_name, c.color_simple, c.source, c.source_id, c.source_url as car_source_url
    FROM photos p LEFT JOIN cars c ON c.id = p.car_id WHERE p.id = ?`, [Number(p.id || p.photo_id)]);
  return row || null;
}

app.get('/api/photo-review', (_req, res) => {
  try {
    const reviewedIds = new Set(readReviewedPhotoIds().map(Number));
    // cross-card pHash groups from current report, enriched from DB
    let groups = [];
    try { groups = JSON.parse(readFileSync(join(ROOT, 'data', 'cross-card-phash-groups-current.json'), 'utf8')).groups || []; } catch { groups = []; }
    const crossGroups = groups.map((g) => {
      const photos = (g.photos || []).map((p) => {
        const row = enrichPhotoRow(p) || {};
        const car = get('SELECT id, registry_no, plate, year, series, body, color_name, color_simple, source, source_id, source_url FROM cars WHERE id = ?', [row.car_id || p.car_id]);
        return {
          id: Number(p.id),
          group: g.group,
          phash: g.phash,
          url: row.url || p.url,
          car_id: row.car_id || p.car_id,
          registry_no: car?.registry_no || p.registry_no,
          plate: car?.plate || p.plate,
          year: car?.year ?? p.year,
          series: car?.series,
          body: car?.body ?? p.body,
          color: car?.color_name || car?.color_simple || p.color,
          source: car?.source || p.source,
          source_id: car?.source_id || p.source_id,
          source_url: row.source_url || p.source_url || car?.source_url,
          caption: row.caption || p.caption,
          kind: row.kind || p.kind,
          position: row.position ?? p.position,
          hidden: Number(row.hidden || 0) === 1,
          hidden_reason: row.hidden_reason || null,
          disputed: Number(row.disputed || 0) === 1,
          disputed_reason: row.disputed_reason || null,
          reviewed: reviewedIds.has(Number(p.id)),
        };
      });
      const closed = photos.every((p) => p.hidden || p.reviewed || p.disputed);
      return { id: g.group, phash: g.phash, status: closed ? 'closed' : 'open', photos };
    });
    // OCR mismatch queue
    const { queue } = loadRepairQueue();
    const ocrItems = queue.map((q) => {
      const row = enrichPhotoRow({ id: q.photo_id }) || {};
      const car = get('SELECT id, registry_no, plate, year, series, body, color_name, color_simple, source, source_id, source_url FROM cars WHERE id = ?', [row.car_id || q.car_id]);
      return {
        id: Number(q.photo_id),
        type: 'ocr_mismatch',
        url: row.url || q.photo_url,
        car_id: row.car_id || q.car_id,
        registry_no: car?.registry_no || q.registry_no,
        plate: car?.plate || q.card_plate,
        ocr_plate: q.ocr_plate,
        status: q.status,
        candidates: q.candidates || [],
        source_url: row.source_url || q.source_url,
        caption: row.caption,
        kind: row.kind,
        year: car?.year,
        series: car?.series,
        body: car?.body,
        color: car?.color_name || car?.color_simple,
        source: car?.source,
        source_id: car?.source_id,
        hidden: Number(row.hidden || 0) === 1,
        disputed: Number(row.disputed || 0) === 1,
        reviewed: reviewedIds.has(Number(q.photo_id)),
      };
    });
    // disputed photos
    const disputedRows = all(`SELECT p.id, p.car_id, p.url, p.caption, p.kind, p.hidden, p.disputed, p.disputed_reason,
      c.registry_no, c.plate, c.year, c.series, c.body, c.color_name, c.color_simple, c.source, c.source_id, c.source_url as car_source_url
      FROM photos p LEFT JOIN cars c ON c.id = p.car_id WHERE p.disputed = 1 ORDER BY p.id DESC`);
    const disputedItems = disputedRows.map((r) => ({
      id: Number(r.id), type: 'disputed', url: r.url, car_id: r.car_id, registry_no: r.registry_no, plate: r.plate,
      reason: r.disputed_reason, source_url: r.source_url || r.car_source_url, caption: r.caption, kind: r.kind,
      year: r.year, series: r.series, body: r.body, color: r.color_name || r.color_simple, source: r.source, source_id: r.source_id,
      hidden: Number(r.hidden || 0) === 1, disputed: true, reviewed: reviewedIds.has(Number(r.id)),
    }));
    // hidden photos
    const hiddenRows = all(`SELECT p.id, p.car_id, p.url, p.caption, p.kind, p.hidden_reason, p.disputed,
      c.registry_no, c.plate, c.year, c.series, c.body, c.color_name, c.color_simple, c.source, c.source_id, c.source_url as car_source_url
      FROM photos p LEFT JOIN cars c ON c.id = p.car_id WHERE p.hidden = 1 ORDER BY p.id DESC`);
    const hiddenItems = hiddenRows.map((r) => ({
      id: Number(r.id), type: 'hidden', url: r.url, car_id: r.car_id, registry_no: r.registry_no, plate: r.plate,
      reason: r.hidden_reason, source_url: r.source_url || r.car_source_url, caption: r.caption, kind: r.kind,
      year: r.year, series: r.series, body: r.body, color: r.color_name || r.color_simple, source: r.source, source_id: r.source_id,
      hidden: true, disputed: Number(r.disputed || 0) === 1, reviewed: reviewedIds.has(Number(r.id)),
    }));
    const openCross = crossGroups.filter((g) => g.status === 'open');
    const queueIds = new Set();
    const unresolvedPendingIds = new Set();
    for (const g of openCross) for (const p of (g.photos || [])) {
      if (!p.hidden && !p.reviewed) {
        queueIds.add(Number(p.id));
        unresolvedPendingIds.add(Number(p.id));
      }
    }
    for (const x of ocrItems) {
      if (!x.hidden && !x.reviewed) {
        queueIds.add(Number(x.id));
        unresolvedPendingIds.add(Number(x.id));
      }
    }
    for (const x of disputedItems) if (!x.reviewed) queueIds.add(Number(x.id));
    for (const x of hiddenItems) if (!x.reviewed) queueIds.add(Number(x.id));
    const allDecisions = readPhotoReviewDecisions();
    const activeDecisions = allDecisions.filter((d) => !d.reverted && d.action !== 'undo');
    const statusCounts = {};
    for (const d of activeDecisions) statusCounts[d.action] = (statusCounts[d.action] || 0) + 1;
    const checkedCount = reviewedIds.size;
    const photoCount = (get('SELECT COUNT(*) AS n FROM photos')?.n || 0);
    const crossPhotoCount = crossGroups.reduce((n, g) => n + (g.photos || []).length, 0);
    const summary = {
      totalInQueue: queueIds.size,
      uniquePhotosInQueue: queueIds.size,
      problemGroups: openCross.length,
      openGroups: openCross.length,
      closedGroups: crossGroups.length - openCross.length,
      totalGroups: crossGroups.length,
      groups: crossGroups.length,
      confirmedWrong: statusCounts.confirmed_wrong_unknown || 0,
      unresolved: unresolvedPendingIds.size,
      unresolvedPending: unresolvedPendingIds.size,
      checked: checkedCount,
      reviewedCount: reviewedIds.size,
      statusCounts,
      photosTotal: photoCount,
      loaded: {
        crossGroups: crossGroups.length,
        crossPhotos: crossPhotoCount,
        ocr: ocrItems.length,
        disputed: disputedItems.length,
        hidden: hiddenItems.length,
      },
      totals: {
        crossGroups: crossGroups.length,
        crossPhotos: crossPhotoCount,
        ocr: ocrItems.length,
        disputed: disputedItems.length,
        hidden: hiddenItems.length,
        photos: photoCount,
      },
    };
    const decisions = allDecisions.slice(-50).reverse();
    return ok(res, {
      summary,
      crossGroups,
      ocrItems,
      disputedItems,
      hiddenItems,
      decisions,
      reviewedCount: reviewedIds.size,
    });
  } catch (err) { return fail(res, 500, err.message); }
});

app.post('/api/photo-review/verify', (req, res) => {
  const { photo_id } = req.body || {};
  try {
    assertWritable();
    const pid = Number(photo_id);
    if (!Number.isFinite(pid)) return fail(res, 400, 'Некорректный photo_id');
    const photo = get('SELECT id, car_id, hidden, hidden_reason, disputed, disputed_reason FROM photos WHERE id = ?', [pid]);
    if (!photo) return fail(res, 404, 'Фото не найдено');
    const reviewedIds = new Set(readReviewedPhotoIds().map(Number));
    const prevReviewed = reviewedIds.has(pid);
    const rp = join(ROOT, 'data', 'reviewed-photos.json');
    let reviewed = [];
    try { reviewed = JSON.parse(readFileSync(rp, 'utf8')); } catch {}
    if (!reviewed.includes(pid)) reviewed.push(pid);
    writeFileSync(rp, JSON.stringify(reviewed));
    const entry = { id: Date.now(), ts: new Date().toISOString(), action: 'verify_correct', photo_id: pid, undo: { type: 'verify', photo_id: pid, prev: { reviewed: prevReviewed, hidden: Number(photo.hidden || 0) === 1, hidden_reason: photo.hidden_reason || null, disputed: Number(photo.disputed || 0) === 1, disputed_reason: photo.disputed_reason || null, car_id: photo.car_id || null } } };
    appendPhotoReviewDecision(entry);
    logChange({ action: 'photo_review_verify', note: `Фото #${pid}: привязка подтверждена` });
    return ok(res, { ok: true, photo_id: pid });
  } catch (err) { return fail(res, 500, err.message); }
});

app.post('/api/photo-review/hide-duplicate', (req, res) => {
  const { photo_id, original_photo_id, reason } = req.body || {};
  try {
    assertWritable();
    const pid = Number(photo_id);
    if (!Number.isFinite(pid)) return fail(res, 400, 'Некорректный photo_id');
    const photo = get('SELECT id, car_id, hidden, disputed, hidden_reason, disputed_reason FROM photos WHERE id = ?', [pid]);
    if (!photo) return fail(res, 404, 'Фото не найдено');
    if (Number(photo.disputed) === 1) return fail(res, 409, 'Фото уже спорное');
    const reviewedIds = new Set(readReviewedPhotoIds().map(Number));
    const prev = { reviewed: reviewedIds.has(pid), hidden: Number(photo.hidden || 0), hidden_reason: photo.hidden_reason || null, disputed: Number(photo.disputed || 0), disputed_reason: photo.disputed_reason || null, car_id: photo.car_id || null };
    run('BEGIN IMMEDIATE');
    run('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = ?', [reason || `duplicate of photo #${original_photo_id || 'unknown'}`, pid]);
    run('COMMIT');
    const entry = { id: Date.now(), ts: new Date().toISOString(), action: 'hide_duplicate', photo_id: pid, original_photo_id: original_photo_id || null, reason: reason || null, undo: { type: 'hide', photo_id: pid, prev } };
    appendPhotoReviewDecision(entry);
    logChange({ action: 'photo_review_hide_duplicate', note: `Фото #${pid} скрыто как дубль оригинала #${original_photo_id || '—'}` });
    // mark reviewed
    const rp = join(ROOT, 'data', 'reviewed-photos.json');
    let reviewed = [];
    try { reviewed = JSON.parse(readFileSync(rp, 'utf8')); } catch {}
    if (!reviewed.includes(pid)) reviewed.push(pid);
    writeFileSync(rp, JSON.stringify(reviewed));
    return ok(res, { ok: true, photo_id: pid });
  } catch (err) {
    try { run('ROLLBACK'); } catch {}
    return fail(res, 500, err.message);
  }
});

app.post('/api/photo-review/decision', (req, res) => {
  const { photo_id, action, target_car, note } = req.body || {};
  try {
    assertWritable();
    const pid = Number(photo_id);
    if (!Number.isFinite(pid)) return fail(res, 400, 'Некорректный photo_id');
    const photo = get('SELECT id, car_id, hidden, hidden_reason, disputed, disputed_reason FROM photos WHERE id = ?', [pid]);
    if (!photo) return fail(res, 404, 'Фото не найдено');
    const reviewedIds = new Set(readReviewedPhotoIds().map(Number));
    const prev = { reviewed: reviewedIds.has(pid), hidden: Number(photo.hidden || 0) === 1, hidden_reason: photo.hidden_reason || null, disputed: Number(photo.disputed || 0) === 1, disputed_reason: photo.disputed_reason || null, car_id: photo.car_id || null };
    const entry = { id: Date.now(), ts: new Date().toISOString(), action: String(action || 'note'), photo_id: pid, from_car: photo.car_id, target_car: target_car || null, note: note || null, undo: { type: 'decision', photo_id: pid, action: String(action || 'note'), prev } };
    // For move decisions, do not move here; move uses /api/repair/move. This endpoint records unresolved/junk/confirmed.
    if (action === 'possible_junk' || action === 'keep' || action === 'confirmed_wrong_unknown') {
      // mark reviewed when the disputed photo has been resolved either way
      if (action === 'possible_junk' || action === 'keep') {
        const rp = join(ROOT, 'data', 'reviewed-photos.json');
        let reviewed = [];
        try { reviewed = JSON.parse(readFileSync(rp, 'utf8')); } catch {}
        if (!reviewed.includes(pid)) reviewed.push(pid);
        writeFileSync(rp, JSON.stringify(reviewed));
      }
    }
    appendPhotoReviewDecision(entry);
    logChange({ action: `photo_review_${action}`, note: note || `Фото #${pid}: ${action}` });
    return ok(res, { ok: true, photo_id: pid });
  } catch (err) { return fail(res, 500, err.message); }
});

app.post('/api/photo-review/undo', (req, res) => {
  try {
    assertWritable();
    const decisions = readPhotoReviewDecisions();
    const last = lastActionablePhotoReviewDecision(decisions);
    if (!last) return fail(res, 404, 'Нет действий для отмены');
    const pid = Number(last.photo_id);
    if (!Number.isFinite(pid)) return fail(res, 400, 'Некорректный photo_id');
    const photo = get('SELECT id, car_id, hidden, hidden_reason, disputed, disputed_reason FROM photos WHERE id = ?', [pid]);
    if (!photo) return fail(res, 404, 'Фото не найдено');
    const undo = last.undo || {};
    let type = undo.type;
    if (!type) {
      if (last.action === 'verify_correct' || last.action === 'verify') type = 'verify';
      else if (last.action === 'hide_duplicate') type = 'hide';
      else if (last.action === 'move' || last.action === 'move_photo') type = 'move';
      else if (last.action === 'restore_hidden' || last.action === 'unhide') type = 'restore_hidden';
      else type = 'decision';
    }
    const prev = undo.prev || {};
    const prevReviewed = prev.reviewed === true || prev.reviewed === 1 || prev.reviewed === 'true';
    const ts = new Date().toISOString();
    // Validate before changing anything.
    if (type === 'move') {
      const fromCar = undo.from_car ?? prev.car_id ?? null;
      const toCar = undo.to_car ?? last.target_car ?? last.to_car ?? null;
      if (!fromCar || !toCar) return fail(res, 400, 'Недостаточно данных для отмены переноса');
      if (String(photo.car_id) !== String(toCar)) return fail(res, 409, 'Фото уже перемещено повторно, отмена невозможна');
    } else if (type === 'hide') {
      if (Number(photo.hidden) !== 1) return fail(res, 409, 'Фото уже восстановлено, отмена невозможна');
    } else if (type === 'restore_hidden') {
      if (Number(photo.hidden) !== 0) return fail(res, 409, 'Фото уже скрыто, отмена невозможна');
    }
    try {
      run('BEGIN IMMEDIATE');
      if (type === 'move') {
        const fromCar = undo.from_car ?? prev.car_id ?? null;
        const toCar = undo.to_car ?? last.target_car ?? last.to_car ?? null;
        run('UPDATE photos SET car_id = ? WHERE id = ?', [fromCar, pid]);
      } else if (type === 'hide') {
        run('UPDATE photos SET hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ? WHERE id = ?',
          [prev.hidden ? 1 : 0, prev.hidden_reason ?? null, prev.disputed ? 1 : 0, prev.disputed_reason ?? null, pid]);
      } else if (type === 'restore_hidden') {
        run('UPDATE photos SET hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ? WHERE id = ?',
          [prev.hidden ? 1 : 0, prev.hidden_reason ?? null, prev.disputed ? 1 : 0, prev.disputed_reason ?? null, pid]);
      }
      run('COMMIT');
    } catch (err) {
      try { run('ROLLBACK'); } catch {}
      throw err;
    }
    // Restore reviewed state only according to the saved previous state.
    const rp = join(ROOT, 'data', 'reviewed-photos.json');
    let reviewed = [];
    try { reviewed = JSON.parse(readFileSync(rp, 'utf8')); } catch {}
    if (prevReviewed) {
      if (!reviewed.map(Number).includes(pid)) reviewed.push(pid);
    } else {
      reviewed = reviewed.filter((x) => Number(x) !== pid);
    }
    writeFileSync(rp, JSON.stringify(reviewed));
    // Preserve the original history entry and mark it reverted; record the undo fact separately.
    const updatedDecisions = decisions.map((d) => (d.id === last.id ? { ...d, reverted: true, reverted_at: ts } : d));
    updatedDecisions.push({
      id: Date.now(),
      ts,
      action: 'undo',
      photo_id: pid,
      undone_decision_id: last.id,
      undone_action: last.action,
      note: `Отменено действие: ${last.action} #${pid}`,
    });
    writeFileSync(join(ROOT, 'data', 'photo-review-decisions.jsonl'), updatedDecisions.map((x) => JSON.stringify(x)).join('\n') + (updatedDecisions.length ? '\n' : ''));
    logChange({ action: 'photo_review_undo', note: `Отменено действие: ${last.action} #${pid}` });
    return ok(res, { ok: true, undone: last });
  } catch (err) {
    try { run('ROLLBACK'); } catch {}
    return fail(res, 500, err.message);
  }
});

app.get('/api/photo-review/history', (_req, res) => {
  try { return ok(res, { items: readPhotoReviewDecisions().slice().reverse() }); }
  catch (err) { return fail(res, 500, err.message); }
});

app.get('/api/export', (req, res) => {
  const cars = listCars(req.query);
  if (String(req.query.format) === 'json') {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="rekord-e-registry.json"');
    return res.send(JSON.stringify({ exported_at: new Date().toISOString(), count: cars.length, cars }, null, 2));
  }
  const csv = toCsv(EXPORT_COLUMNS, cars);
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', 'attachment; filename="rekord-e-registry.csv"');
  return res.send(`\uFEFF${csv}`);
});

// Экспорт слабых записей из отчётов распознавания.
app.get('/api/export/weak', (req, res) => {
  const format = String(req.query.format || 'json');
  let color = [], body = [], series = [], photoAttr = [];
  try {
    const r = JSON.parse(readFileSync(join(ROOT, 'data', 'recolor-report.json'), 'utf8'));
    color = (r.entries || []).filter((e) => e.status === 'weak').map((e) => ({ type: 'color', registryNo: e.registryNo, before: e.before, pred: e.pred, conf: e.conf }));
  } catch {}
  try {
    const r = JSON.parse(readFileSync(join(ROOT, 'data', 'body-report.json'), 'utf8'));
    body = (r.entries || []).filter((e) => e.status === 'weak').map((e) => ({ type: 'body', registryNo: e.registryNo, before: e.before, pred: e.pred, conf: e.conf }));
  } catch {}
  try {
    const r = JSON.parse(readFileSync(join(ROOT, 'data', 'series-report.json'), 'utf8'));
    series = (r.entries || []).filter((e) => e.status === 'weak').map((e) => ({ type: 'series', registryNo: e.registryNo, before: e.before, pred: e.pred, conf: e.conf, reason: e.reason }));
  } catch {}
  try {
    const r = JSON.parse(readFileSync(join(ROOT, 'data', 'photo-attr-report.json'), 'utf8'));
    photoAttr = (r.weak || []).map((e) => ({ type: 'photo-attr', registryNo: e.registryNo, photoId: e.photoId, angle: e.angle, angleConf: e.angleConf, photoType: e.photoType, photoTypeConf: e.photoTypeConf }));
  } catch {}
  const all = [...color, ...body, ...series, ...photoAttr];
  if (format === 'csv') {
    const cols = ['type', 'registryNo', 'before', 'pred', 'conf', 'reason', 'photoId', 'angle', 'angleConf', 'photoType', 'photoTypeConf'];
    const lines = [cols.join(',')];
    for (const e of all) {
      lines.push(cols.map((c) => JSON.stringify(e[c] ?? '')).join(','));
    }
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="weak-records.csv"');
    return res.send(`\uFEFF${lines.join('\n')}`);
  }
  res.setHeader('content-type', 'application/json; charset=utf-8');
  return res.send(JSON.stringify({ generatedAt: new Date().toISOString(), counts: { color: color.length, body: body.length, series: series.length, photoAttr: photoAttr.length, total: all.length }, color, body, series, photoAttr }, null, 2));
});

// Статика: public/ всегда, собранный фронтенд — если есть dist/
app.use(express.static(join(ROOT, 'public'), { maxAge: '7d' }));
const dist = join(ROOT, 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.sendFile(join(dist, 'index.html'));
  });
}

app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return fail(res, 404, 'Такого метода API нет');
  return next();
});

// Единый обработчик ошибок: API всегда отвечает JSON, а не HTML-страницей.
app.use((err, req, res, next) => {
  if (req.path && req.path.startsWith('/api/')) {
    console.error('API error:', err && err.message ? err.message : err);
    return fail(res, 500, err && err.message ? err.message : 'Внутренняя ошибка сервера');
  }
  return next(err);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Rekord E registry API: http://0.0.0.0:${PORT}`);
  console.log(`Всего записей в базе: ${stats().total}`);
});
