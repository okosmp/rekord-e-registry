import { mkdirSync, openSync, readFileSync, existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, DATA_DIR, all, get, run, assertWritable } from './db.mjs';

// Очередь ручной проверки объединяет уже спорные фото и рекомендации модели.
// Рекомендации остаются в обычных карточках до решения пользователя.
// Ручные ответы сохраняются в photo_labels и используются при обучении.

const MODEL_SCRIPT = join(ROOT, 'scratchpad', 'relabel.py');
const MODEL_REPORT = join(DATA_DIR, 'junk-model.json');
const JOB_STATUS = join(DATA_DIR, 'junk-job.json');
const MODEL_CANDIDATES = join(DATA_DIR, 'junk-candidates.json');
const RETRAIN_LOG = join(DATA_DIR, 'junk-retrain.log');
const MANUAL_ACTIONS_LOG = join(DATA_DIR, 'photo-review-actions.jsonl');

let retrainJob = null;
let retrainPending = false;

function normalizeIds(ids) {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0))];
}

function readModelCandidates() {
  try {
    if (!existsSync(MODEL_CANDIDATES)) return [];
    const data = JSON.parse(readFileSync(MODEL_CANDIDATES, 'utf8'));
    return [...(Array.isArray(data.candidates) ? data.candidates : []),
      ...(Array.isArray(data.uncertain) ? data.uncertain : [])]
      .filter((x) => Number.isInteger(Number(x.id)) && Number(x.id) > 0)
      .sort((a, b) => Number(b.prob || 0) - Number(a.prob || 0));
  } catch {
    return [];
  }
}

export function listDisputed() {
  const manual = all(
    `SELECT p.id, p.car_id, c.registry_no, c.year, c.series, c.plate, c.city, c.country,
            p.url, p.caption, p.kind, p.phash,
            COALESCE(NULLIF(TRIM(p.disputed_reason), ''), 'Причина ранее не зафиксирована') AS reason,
            p.disputed_at,
            0 AS candidate, NULL AS probability
     FROM photos p LEFT JOIN cars c ON c.id = p.car_id
     WHERE p.disputed = 1 AND COALESCE(p.hidden, 0) = 0
     ORDER BY p.disputed_at DESC, p.id DESC`,
  );
  const model = readModelCandidates();
  if (!model.length) return manual;
  const byId = new Map(model.map((x) => [Number(x.id), x]));
  const ids = [...byId.keys()];
  const rows = [];
  for (let i = 0; i < ids.length; i += 400) {
    const part = ids.slice(i, i + 400);
    const marks = part.map(() => '?').join(',');
    rows.push(...all(
      `SELECT p.id, p.car_id, c.registry_no, c.year, c.series, c.plate, c.city, c.country,
              p.url, p.caption, p.kind, p.phash, NULL AS disputed_at
       FROM photos p LEFT JOIN cars c ON c.id = p.car_id
       WHERE p.id IN (${marks}) AND COALESCE(p.hidden, 0) = 0 AND COALESCE(p.disputed, 0) = 0
         AND NOT EXISTS (SELECT 1 FROM photo_labels l
                         WHERE l.photo_id = p.id OR (l.photo_id IS NULL AND l.url = p.url))`,
      part,
    ));
  }
  const suggestions = rows.map((row) => {
    const score = byId.get(Number(row.id));
    const pct = Math.round(Number(score.prob) * 100);
    return { ...row, candidate: 0, probability: Number(score.prob),
      reason: `Автоматическая проверка обнаружила подозрительные признаки, но конкретную визуальную причину модель не указала (уверенность ${pct}%). Требуется ваша проверка.` };
  }).sort((a, b) => b.probability - a.probability);
  return [...manual, ...suggestions];
}

/** Счётчики рекомендаций модели и исключённых из очереди фотографий. */
export function disputedCandidateStats() {
  const raw = readModelCandidates();
  const byId = new Map(raw.map((x) => [Number(x.id), x]));
  const formed = byId.size;
  const excluded = [];
  for (const id of byId.keys()) {
    const row = get('SELECT id, hidden, disputed FROM photos WHERE id = ?', [id]);
    let reason = null;
    if (!row) reason = 'запись отсутствует в БД';
    else if (Number(row.hidden) === 1) reason = 'hidden=1';
    else if (Number(row.disputed) === 1) reason = 'disputed=1';
    else {
      const lab = get(
        'SELECT 1 AS x FROM photo_labels WHERE photo_id = ? OR (photo_id IS NULL AND url = (SELECT url FROM photos WHERE id = ?))',
        [id, id],
      );
      if (lab) reason = 'имеется человеческая метка';
    }
    if (reason) excluded.push({ id, reason });
  }
  const available = formed - excluded.length;
  return { formed, available, excluded };
}

/** Журнал ручных действий пользователя по спорным фото. */
function readManualActions() {
  try {
    return readFileSync(MANUAL_ACTIONS_LOG, 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

export function manualActionStats() {
  const actions = readManualActions();
  const restoredIds = new Set();
  const hiddenIds = new Set();
  let legacyRestored = 0;
  let legacyHidden = 0;
  for (const a of actions) {
    if (a.action === 'restore') {
      if (Array.isArray(a.restoredIds)) {
        for (const id of a.restoredIds) restoredIds.add(Number(id));
      } else {
        legacyRestored += Number(a.restored || 0);
      }
    }
    if (a.action === 'hide') {
      if (Array.isArray(a.hiddenIds)) {
        for (const id of a.hiddenIds) hiddenIds.add(Number(id));
      } else {
        legacyHidden += Number(a.hidden || 0);
      }
    }
  }
  return { restored: restoredIds.size + legacyRestored, hidden: hiddenIds.size + legacyHidden, history: actions.slice(-50) };
}

/** Фото, скрытые автоматически (дубликаты и т. п.) — не в очереди проверки мусора. */
export function listHidden() {
  return all(
    `SELECT p.id, p.car_id, c.registry_no, c.year, c.series, c.plate, c.city, c.country,
            p.url, p.caption, p.kind, p.phash, p.hidden_reason AS reason, p.disputed_at AS hidden_at
     FROM photos p LEFT JOIN cars c ON c.id = p.car_id
     WHERE COALESCE(p.hidden, 0) = 1
     ORDER BY p.id DESC`,
  );
}

export function restoreHidden(ids, note = 'Возвращено из скрытых') {
  const list = normalizeIds(ids);
  let restored = 0;
  for (const id of list) {
    const row = get('SELECT id FROM photos WHERE id = ? AND COALESCE(hidden, 0) = 1', [id]);
    if (!row) continue;
    run('UPDATE photos SET hidden = 0, hidden_reason = NULL WHERE id = ?', [id]);
    restored += 1;
  }
  return { restored };
}

/** Убрать фото из реестра и поставить в очередь на проверку. */
function isGenericReason(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return true;
  return t === 'спорное фото' || t === 'спорная фотография' || t.startsWith('спорное фото:') ||
    t.includes('проверяет пользователь') || t.includes('рекомендация модели');
}

function mergeDisputedReason(existing, incoming) {
  const e = String(existing || '').trim();
  const i = String(incoming || '').trim();
  if (!i) return e || 'Причина ранее не зафиксирована';
  if (!e) return i;
  if (e === i) return e;
  if (e.includes(i)) return e;
  if (isGenericReason(i) && !isGenericReason(e)) return e;
  if (isGenericReason(e) && !isGenericReason(i)) return i;
  return `${e}; ${i}`;
}

export function markDisputed(ids, reason = 'Спорное фото: проверяет пользователь') {
  const list = normalizeIds(ids);
  const ts = new Date().toISOString();
  let updated = 0;
  let skipped = 0;
  for (const id of list) {
    const row = get('SELECT id, disputed_reason FROM photos WHERE id = ?', [id]);
    if (!row) {
      skipped += 1;
      continue;
    }
    const finalReason = mergeDisputedReason(row.disputed_reason, reason);
    const info = run(
      'UPDATE photos SET disputed = 1, disputed_reason = ?, disputed_at = COALESCE(disputed_at, ?) WHERE id = ?',
      [finalReason, ts, id],
    );
    updated += Number(info.changes || 0);
  }
  return { updated, skipped };
}

function addLabel(row, label, source, reason) {
  run(
    `INSERT INTO photo_labels (photo_id, car_id, registry_no, url, phash, label, source, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id ?? null,
      row.car_id ?? null,
      row.registry_no ?? null,
      row.url,
      row.phash ?? null,
      label,
      source,
      reason ?? null,
      new Date().toISOString(),
    ],
  );
}

function reviewRow(id) {
  const candidateIds = new Set(readModelCandidates().map((x) => Number(x.id)));
  return get(
    `SELECT p.*, c.registry_no FROM photos p LEFT JOIN cars c ON c.id = p.car_id
     WHERE p.id = ?
       AND ((COALESCE(p.hidden, 0) = 1 AND (COALESCE(p.hidden_reason, '') LIKE '%мусор%'
             OR COALESCE(p.hidden_reason, '') LIKE '%junk%'
             OR COALESCE(p.hidden_reason, '') LIKE 'Пользователь%'))
         OR p.disputed = 1
         OR (? = 1 AND NOT EXISTS (
           SELECT 1 FROM photo_labels l
           WHERE l.photo_id = p.id OR (l.photo_id IS NULL AND l.url = p.url)
         )))`,
    [id, candidateIds.has(Number(id)) ? 1 : 0],
  );
}

/** Пользователь подтвердил: мусор. Записать метку и скрыть фото (обратимо). */
export function confirmJunk(ids, note = 'Пользователь подтвердил: мусор') {
  assertWritable();
  const list = normalizeIds(ids);
  const ts = new Date().toISOString();
  let hidden = 0;
  let skipped = 0;
  const skippedIds = [];
  const hiddenIds = [];
  for (const id of list) {
    const row = reviewRow(id);
    if (!row) {
      skipped += 1;
      skippedIds.push(id);
      continue;
    }
    addLabel(row, 'junk', 'user', note);
    run(
      'UPDATE photos SET hidden = 1, hidden_reason = ?, disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE id = ?',
      [String(note || 'Пользователь подтвердил: мусор'), id],
    );
    hidden += 1;
    hiddenIds.push(id);
  }
  try {
    appendFileSync(MANUAL_ACTIONS_LOG, JSON.stringify({
      ts, action: 'hide', requested: list.length, hidden, skipped, skippedIds, hiddenIds, note: String(note || ''),
    }) + '\n');
  } catch { /* журнал не должен ломать операцию */ }
  // deleted сохранён для обратной совместимости; новым кодом не использовать.
  return { hidden, skipped, skippedIds, ts, deleted: hidden };
}

/** Пользователь подтвердил: нужное фото. Записать метку и вернуть в реестр.
 *  Возвращает и скрытые фото: снимает hidden=1, чтобы запись снова была видна. */
export function restorePhotos(ids, note = 'Пользователь подтвердил: нужное фото') {
  assertWritable();
  const list = normalizeIds(ids);
  const ts = new Date().toISOString();
  let restored = 0;
  let skipped = 0;
  const skippedIds = [];
  const restoredIds = [];
  for (const id of list) {
    const row = reviewRow(id);
    if (!row) {
      skipped += 1;
      skippedIds.push(id);
      continue;
    }
    addLabel(row, 'keep', 'user', note);
    run(
      'UPDATE photos SET disputed = 0, disputed_reason = NULL, disputed_at = NULL, hidden = 0, hidden_reason = NULL WHERE id = ?',
      [id],
    );
    restored += 1;
    restoredIds.push(id);
  }
  try {
    appendFileSync(MANUAL_ACTIONS_LOG, JSON.stringify({
      ts, action: 'restore', requested: list.length, restored, skipped, skippedIds, restoredIds, note: String(note || ''),
    }) + '\n');
  } catch { /* журнал не должен ломать операцию */ }
  return { restored, skipped, skippedIds, ts };
}

/** Счётчики последних ответов пользователя: уникальные фотографии по последней метке.
 *  Одна фотография считается один раз: берётся последняя метка (по id).
 *  Метки без photo_id пытаются привязаться к фотографии по URL, чтобы не
 *  дублировать счётчик при наличии и старой (без photo_id), и новой метки. */
export function labelStats() {
  const labels = all('SELECT id, photo_id, url, label FROM photo_labels');
  const photoIdsByUrl = new Map();
  const resolvePhotoIds = (url) => {
    if (photoIdsByUrl.has(url)) return photoIdsByUrl.get(url);
    const rows = all('SELECT id FROM photos WHERE url = ?', [url]);
    const ids = rows.map((r) => r.id);
    photoIdsByUrl.set(url, ids);
    return ids;
  };
  const canonicalKey = (row) => {
    if (row.photo_id != null) return `photo:${row.photo_id}`;
    const ids = resolvePhotoIds(row.url);
    if (ids.length === 1) return `photo:${ids[0]}`;
    return `url:${row.url}`;
  };
  const latest = new Map();
  for (const row of labels) {
    const key = canonicalKey(row);
    const prev = latest.get(key);
    if (!prev || row.id > prev.id) latest.set(key, row);
  }
  let junk = 0;
  let keep = 0;
  for (const row of latest.values()) {
    if (row.label === 'junk') junk += 1;
    else if (row.label === 'keep') keep += 1;
  }
  return { junk, keep, total: junk + keep };
}

export function junkModelReport() {
  if (!existsSync(MODEL_REPORT)) return null;
  try {
    return JSON.parse(readFileSync(MODEL_REPORT, 'utf8'));
  } catch {
    return null;
  }
}

function readLog() {
  try {
    return readFileSync(RETRAIN_LOG, 'utf8').split('\n').slice(-25).join('\n');
  } catch {
    return '';
  }
}

export function startJunkRetrain() {
  if (retrainJob) {
    // Ответ пользователя пришёл во время работы: после текущего запуска
    // переобучим и просканируем ещё раз, уже с новой меткой.
    retrainPending = true;
    return { started: false, running: true, queued: true, pid: retrainJob.pid };
  }
  mkdirSync(join(DATA_DIR, 'junk-imgs'), { recursive: true });
  const startedAt = new Date().toISOString();
  try {
    writeFileSync(JOB_STATUS, JSON.stringify({
      running: true, phase: 'starting', label: 'Запуск обучения и сканирования…',
      done: 0, total: 1, percent: 0, startedAt, scan: null, error: null,
    }));
  } catch { /* статус перезапишет скрипт */ }
  const out = openSync(RETRAIN_LOG, 'w');
  const child = spawn('python3', [MODEL_SCRIPT, 'junk'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
  });
  retrainJob = { startedAt, pid: child.pid };
  child.on('exit', () => {
    retrainJob = null;
    if (retrainPending) {
      retrainPending = false;
      startJunkRetrain();
    }
  });
  child.on('error', () => { retrainJob = null; });
  child.unref();
  return { started: true, running: true, pid: child.pid, queued: false };
}

function readJobStatus() {
  try {
    return JSON.parse(readFileSync(JOB_STATUS, 'utf8'));
  } catch {
    return null;
  }
}

export function junkRetrainStatus() {
  const job = readJobStatus();
  const running = !!retrainJob || retrainPending;
  return {
    running,
    pending: retrainPending,
    startedAt: retrainJob?.startedAt ?? job?.startedAt ?? null,
    pid: retrainJob?.pid ?? null,
    log: readLog(),
    report: junkModelReport(),
    job,
  };
}
