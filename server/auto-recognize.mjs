// Автоматический запуск распознавания после добавления фотографий.
//
// Вызывается из store.mjs при вставке каждого нового фото (ручной ввод,
// загрузка файла, импорт из CSV/JSON, сборщики с сайтов, Номерограм).
// Работает в облаке на сервере: ставит машины в очередь и запускает
// фоновый скрипт scripts/auto-recognize.sh. Скрипт сам ждёт паузу, считает
// pHash, госномер, цвет/кузов/серию/ракурс/тип/мусор и обновляет список
// похожих фото.
//
// Повторные вызовы во время массового импорта не плодят процессы: новый
// процесс запускается не чаще, чем раз в 30 секунд.

import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

const DATA = join(ROOT, 'data');
const PENDING = join(DATA, 'auto-recognize.pending');
const LAUNCH_STAMP = join(DATA, '.auto-recognize.launched');
const AUTO_LOCK = join(DATA, '.auto-recognize.lock');
const LOG = join(DATA, 'auto-recognize.log');
const LAST_RESULT = join(DATA, 'auto-recognize.json');

function launchAgeMs() {
  try {
    if (!existsSync(LAUNCH_STAMP)) return Infinity;
    const v = Number(readFileSync(LAUNCH_STAMP, 'utf8'));
    return Number.isFinite(v) ? Date.now() - v : Infinity;
  } catch {
    return Infinity;
  }
}

/** Поставить машину в очередь на распознавание. Безопасно вызывать часто. */
export function scheduleAutoRecognize(carId = null, reason = 'photo') {
  try {
    if (process.env.REKORD_AUTO_RECOGNIZE === '0') return;
    mkdirSync(DATA, { recursive: true });
    appendFileSync(PENDING, `${carId || ''}\t${reason}\t${new Date().toISOString()}\n`);
    if (launchAgeMs() < 30000) return;
    writeFileSync(LAUNCH_STAMP, String(Date.now()));
    const child = spawn('sh', [join(ROOT, 'scripts', 'auto-recognize.sh')], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env },
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ошибка очереди не должна ломать импорт.
  }
}

/** Состояние автораспознавания для /api/recognize/auto. */
export function autoRecognizeStatus() {
  let pending = 0;
  try {
    if (existsSync(PENDING)) pending = readFileSync(PENDING, 'utf8').split('\n').filter(Boolean).length;
  } catch { /* нет файла */ }
  let busy = false;
  try {
    busy = spawnSync('flock', ['-n', AUTO_LOCK, 'true'], { timeout: 3000 }).status !== 0;
  } catch { /* нет flock */ }
  let last = null;
  try { last = JSON.parse(readFileSync(LAST_RESULT, 'utf8')); } catch { /* нет отчёта */ }
  let log = '';
  try { log = readFileSync(LOG, 'utf8').split('\n').slice(-25).join('\n'); } catch { /* нет лога */ }
  return { pending, busy, last, log };
}

/** Забыть старую очередь (например, после ручного полного прогона). */
export function clearAutoPending() {
  try { if (existsSync(PENDING)) unlinkSync(PENDING); } catch { /* ignore */ }
}
