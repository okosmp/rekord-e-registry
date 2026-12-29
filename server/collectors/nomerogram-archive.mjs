// Поиск страниц Nomerogram.ru по госномеру через архив Интернета (Wayback Machine).
//
// Сам nomerogram.ru закрыт антиботом QRATOR (403 на любой запрос с сервера),
// поисковики из этого окружения отдают заглушки, поэтому единственный рабочий
// канал — архивные копии страниц /e/<id>-<hash>/.
//
// Стратегия: один раз получаем из CDX список всех архивных страниц /e/* (~25 тыс.),
// затем читаем у каждой только <title> (в нём госномер) и обрываем загрузку.
// Индекс «госномер → страница» сохраняется на диск, скан возобновляемый.

import { mkdirSync } from 'node:fs';
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CYR_LATIN = { A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' };

/** Госномер в каноническом виде: верхний регистр, только буквы/цифры, латиница → кириллица. */
export function canonPlate(raw) {
  if (!raw) return '';
  return String(raw)
    .toUpperCase()
    .replace(/[^0-9A-ZА-ЯЁ]/g, '')
    .replace(/[A-Z]/g, (ch) => CYR_LATIN[ch] || ch);
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readTitle(url, { timeoutMs = 45000, settle = 0 } = {}) {
  if (settle) await sleep(settle);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: 'text/html' },
    });
    if (!res.ok || !res.body) {
      ctrl.abort();
      return { status: res.status };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      buf += decoder.decode(value, { stream: true });
      const m = buf.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (m) {
        ctrl.abort();
        return { status: res.status, title: decodeEntities(m[1]).trim(), bytes };
      }
      if (bytes > 250000) break;
    }
    return { status: res.status, title: '', bytes };
  } catch (err) {
    return { status: 0, error: err.name === 'AbortError' ? 'timeout' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

/** Список архивных страниц из CDX (кэшируется на диск). */
export async function loadCdx({ cacheDir, log = () => {} } = {}) {
  const file = join(cacheDir, 'nomerogram-cdx.json');
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'));
    if (Array.isArray(cached.pages) && cached.pages.length) {
      log(`CDX: ${cached.pages.length} страниц из кэша`);
      return cached.pages;
    }
  } catch { /* кэша нет */ }

  log('CDX: запрашиваю список архивных страниц nomerogram.ru/e/*');
  const url = 'http://web.archive.org/cdx/search/cdx'
    + '?url=nomerogram.ru/e/*&fl=original,timestamp&collapse=urlkey&filter=statuscode:200';
  const pages = [];
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      for (const line of text.split('\n')) {
        const [original, timestamp] = line.trim().split(/\s+/);
        if (!original || !timestamp) continue;
        pages.push({ original, timestamp });
      }
      break;
    } catch (err) {
      log(`CDX: ошибка (${err.message}), попытка ${attempt}/4`);
      await sleep(5000 * attempt);
    }
  }
  if (pages.length) await writeFile(file, JSON.stringify({ fetchedAt: new Date().toISOString(), pages }));
  log(`CDX: получено ${pages.length} страниц`);
  return pages;
}

// HTTPS у web.archive.org с этого хоста отдаётся как connection refused (блокировка
// по SNI), по HTTP архив работает — поэтому качаем по http, а пользователю
// показываем https-ссылку.
function archiveUrl(page) {
  return `http://web.archive.org/web/${page.timestamp}id_/${page.original}`;
}

// Форматы, которые точно являются госномером (а не словом «ПРОВЕРКА» из заголовка).
const PLATE_PATTERNS = [
  /^[АВЕКМНОРСТУХ]\d{3}[АВЕКМНОРСТУХ]{2}\d{2,3}$/, // А123ВС77
  /^[АВЕКМНОРСТУХ]\d{4}\d{2,3}$/, // А123477
  /^\d{4}[А-Я]{2}\d{1,2}$/, // 1234АВ12 (старый/прицеп)
  /^\d{3}[А-Я]{2}\d{1,2}-?\d?$/, // 123АВ45
];

function looksLikePlate(plate) {
  return PLATE_PATTERNS.some((re) => re.test(plate));
}

function titleToPlate(title) {
  const text = String(title || '');
  const m = text.match(/Номер\s+([^<]{3,48})/i);
  if (!m) return '';
  // Отрезаем всё после разделителя: «Номер А123ВС77 - проверка авто…».
  const seg = m[1].split(/\s+[-–—]\s+/)[0].trim();
  const plate = canonPlate(seg);
  if (plate.length < 4 || plate.length > 11) return '';
  return looksLikePlate(plate) ? plate : '';
}

function titleToRegion(title) {
  const m = String(title || '').split(/\s-\s/);
  return m.length > 2 ? m[m.length - 1].trim() : '';
}

/**
 * Скан архива: индексирует «госномер → страница».
 * Возобновляемый: уже обработанные адреса пропускаются.
 */
export async function scanArchive({
  cacheDir,
  concurrency = 10,
  limit = 0,
  log = () => {},
  progressEvery = 200,
} = {}) {
  mkdirSync(cacheDir, { recursive: true });
  const pages = await loadCdx({ cacheDir, log });
  const indexFile = join(cacheDir, 'nomerogram-index.json');
  const doneFile = join(cacheDir, 'nomerogram-done.txt');

  let index = { updatedAt: null, pages: {} };
  try {
    index = JSON.parse(await readFile(indexFile, 'utf8'));
    if (!index.pages) index.pages = {};
  } catch { /* новый индекс */ }

  const done = new Set();
  try {
    const text = await readFile(doneFile, 'utf8');
    for (const line of text.split('\n')) if (line.trim()) done.add(line.trim());
  } catch { /* первый запуск */ }

  const queue = pages.filter((p) => !done.has(p.original));
  log(`Скан: всего ${pages.length}, обработано ранее ${done.size}, к обработке ${queue.length}`);
  const target = limit > 0 ? queue.slice(0, limit) : queue;

  const stats = { scanned: 0, matched: 0, errors: 0, http: {} };
  let cursor = 0;
  let sinceSave = 0;
  let backoff = 0;

  const save = async () => {
    index.updatedAt = new Date().toISOString();
    await writeFile(indexFile, JSON.stringify(index));
  };

  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= target.length) return;
      const page = target[i];
      let attempt = 0;
      let result;
      while (true) {
        result = await readTitle(archiveUrl(page));
        const soft = result.status === 429 || result.status === 503 || result.status === 0;
        if (soft) {
          attempt++;
          // Архив режет частоту: при серии ошибок притормаживаем весь скан.
          if (result.status === 429 || result.status === 503) backoff = Math.min(backoff + 200, 5000);
          if (attempt > 3) break;
          await sleep(1500 * attempt + backoff);
          continue;
        }
        break;
      }
      if (result.status === 200) backoff = Math.max(0, backoff - 100);
      stats.scanned++;
      const key = result.status || (result.error || 'err');
      stats.http[key] = (stats.http[key] || 0) + 1;
      if (result.status !== 200) stats.errors++;
      const plate = titleToPlate(result.title);
      if (plate) {
        stats.matched++;
        const prev = index.pages[plate];
        // оставляем самое свежее архивное сохранение
        if (!prev || String(page.timestamp) > String(prev.timestamp || '')) {
          index.pages[plate] = {
            plate,
            url: page.original,
            archiveUrl: `http://web.archive.org/web/${page.timestamp}id_/${page.original}`,
            webUrl: `https://web.archive.org/web/${page.timestamp}/${page.original}`,
            timestamp: page.timestamp,
            region: titleToRegion(result.title),
          };
        }
      }
      // Помечаем страницу обработанной только при успешном чтении: сбойные
      // (429/обрыв) должны попасть в следующий проход.
      if (result.status === 200) await appendFile(doneFile, `${page.original}\n`);
      sinceSave++;
      if (sinceSave >= progressEvery) {
        sinceSave = 0;
        await save();
        log(`Скан: ${stats.scanned}/${target.length}, номеров в индексе ${Object.keys(index.pages).length}, ошибок ${stats.errors}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  await save();
  log(`Скан завершён: обработано ${stats.scanned}, найдено номеров ${stats.matched}, ошибок ${stats.errors}`);
  return { ...stats, index, total: pages.length, done: done.size + stats.scanned };
}

/** Загрузить индекс «госномер → страница» без сканирования. */
export async function loadIndex(cacheDir) {
  try {
    const idx = JSON.parse(await readFile(join(cacheDir, 'nomerogram-index.json'), 'utf8'));
    return idx.pages ? idx : { pages: {} };
  } catch {
    return { pages: {} };
  }
}

/** Полная страница из архива: фото и регион. */
export async function fetchArchivedPage(entry) {
  const url = (entry.webUrl || entry.archiveUrl || `http://web.archive.org/web/2024/${entry.url}`)
    .replace('https://web.archive.org', 'http://web.archive.org');
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { 'user-agent': UA, accept: 'text/html' },
      });
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) { await sleep(4000 * attempt); continue; }
        return { ok: false, error: `HTTP ${res.status}` };
      }
      const html = await res.text();
      const photos = [];
      const seen = new Set();
      for (const m of html.matchAll(/https?:\/\/s\.nomerogram\.ru\/photo\/[A-Za-z0-9_-]+\.jpe?g/gi)) {
        if (!seen.has(m[0])) { seen.add(m[0]); photos.push(m[0]); }
      }
      return {
        ok: true,
        plate: entry.plate || titleToPlate((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]),
        region: entry.region || titleToRegion((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]),
        photos,
        pageUrl: entry.url,
        archiveUrl: url,
      };
    } catch (err) {
      await sleep(3000 * attempt);
      if (attempt === 3) return { ok: false, error: err.message };
    }
  }
  return { ok: false, error: 'не удалось загрузить' };
}

export default { canonPlate, loadCdx, scanArchive, loadIndex, fetchArchivedPage };
