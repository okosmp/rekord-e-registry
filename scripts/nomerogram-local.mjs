#!/usr/bin/env node
// ============================================================================
// Номерограм — локальный сборщик (запускается на ПК пользователя)
// ============================================================================
//
// Почему локально: nomerogram.ru блокирует IP дата-центров (403). С домашнего
// российского IP сайт открывается нормально.
//
// Что делает:
//   1. Читает список целей из data/nomerogram-targets.json (175 машин).
//   2. Для каждой машины ищет её страницу на nomerogram.ru по госномеру.
//   3. Собирает: фото (s.nomerogram.ru), ссылки на объявления, текст, год,
//      пробег, цену, регион и т.д.
//   4. Переходит по ссылкам на объявления и собирает дополнительные данные.
//   5. Сохраняет результат в data/nomerogram-local-results.json.
//   6. Показывает подробный прогресс: что получилось, что нет.
//
// Установка (один раз):
//   npm install puppeteer
//   (или: npm install puppeteer-core + Chrome уже установлен)
//
// Запуск:
//   node scripts/nomerogram-local.mjs
//   node scripts/nomerogram-local.mjs --limit 10       # только 10 машин
//   node scripts/nomerogram-local.mjs --resume        # продолжить с места остановки
//   node scripts/nomerogram-local.mjs --from 50        # начать с 50-й машины
//
// Результат: data/nomerogram-local-results.json
// Передайте этот файл обратно (или положите в папку data/ проекта).
//
// ============================================================================

import { readFile, writeFile, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const TARGETS_PATH = join(ROOT, 'data', 'nomerogram-targets.json');
const RESULTS_PATH = join(ROOT, 'data', 'nomerogram-local-results.json');
const PROGRESS_PATH = join(ROOT, 'data', 'nomerogram-local-progress.json');

// ---------- аргументы ----------
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : fallback;
};
const LIMIT = Number(value('limit', 0)) || 0;
const FROM = Number(value('from', 0)) || 0;
const RESUME = flag('resume');
const PLATE_FILTER = String(value('plate', '') || '').trim();
const REDO_PHOTOS = flag('redo-photos');
const CONCURRENCY = 1; // последовательно — чтобы не получить капчу
const DELAY_MS = 2000; // пауза между запросами
const AD_DELAY_MS = 1500;
const PAGE_TIMEOUT = 30000;

// ---------- утилиты ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log(`[${new Date(Date.now() + 3*3600000).toISOString().slice(11, 19)}] ${msg}`);
const logDetail = (label, value) => {
  if (value === null || value === undefined || value === '') return;
  console.log(`       ${label}: ${String(value).slice(0, 200)}`);
};

function canonPlate(raw) {
  if (!raw) return '';
  const CYR_LATIN = { A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' };
  return String(raw).toUpperCase().replace(/[^0-9A-ZА-ЯЁ]/g, '')
    .replace(/[A-Z]/g, (ch) => CYR_LATIN[ch] || ch);
}

// ---------- Puppeteer ----------
let browser = null;
let page = null;

async function initBrowser() {
  let puppeteer;
  try {
    puppeteer = await import('puppeteer');
  } catch {
    try {
      puppeteer = await import('puppeteer-core');
    } catch {
      console.error('ОШИБКА: puppeteer не установлен.');
      console.error('Установите: npm install puppeteer');
      console.error('Или: npm install puppeteer-core (если Chrome уже есть)');
      process.exit(1);
    }
  }

  const launchOpts = {
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-dev-shm-usage',
      '--window-size=1280,800',
    ],
  };

  // Попытка найти Chrome
  const chromePaths = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);

  for (const p of chromePaths) {
    if (existsSync(p)) {
      launchOpts.executablePath = p;
      break;
    }
  }

  log('Запуск браузера...');
  browser = await puppeteer.default.launch(launchOpts);
  page = await browser.newPage();

  // Маскируем автоматизацию
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
    window.chrome = { runtime: {} };
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    Object.defineProperty(navigator, 'languages', { get: () => ['ru-RU', 'ru', 'en-US', 'en'] });
  });

  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36');
  await page.setViewport({ width: 1280, height: 800 });
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7' });

  log('Браузер запущен.');
}

async function closeBrowser() {
  if (browser) {
    await browser.close();
    browser = null;
    page = null;
  }
}

// ---------- сбор данных со страницы ----------
async function collectPageData(url) {
  const result = {
    url,
    ok: false,
    title: '',
    plate: '',
    photos: [],
    adLinks: [],
    photoPages: [],
    allLinks: [],
    text: '',
    fields: {},
    html: '',
  };

  try {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT });
    await sleep(1000);

    result.title = await page.title();
    result.html = await page.content();
    result.ok = true;

    // Платина из title
    const titleMatch = result.title.match(/Номер\s+([A-ZА-Я0-9\s-]+)/i);
    if (titleMatch) result.plate = canonPlate(titleMatch[1]);

    // Фото (включая оригиналы из srcset и data-атрибутов)
    const photos = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      const out = [];
      for (const img of imgs) {
        // srcset: берём самый большой размер
        let best = img.src || img.dataset.src || img.dataset.lazySrc || img.dataset.original || '';
        if (img.srcset) {
          const candidates = img.srcset.split(',').map((s) => s.trim().split(/\s+/));
          let maxW = 0;
          for (const c of candidates) {
            const url = c[0];
            const w = parseInt(c[1]) || 0;
            if (w > maxW) { maxW = w; best = url; }
          }
          if (maxW === 0 && candidates.length) best = candidates[candidates.length - 1][0];
        }
        if (best) out.push(best);
        // data-атрибуты с оригиналами
        for (const k of ['data-src', 'data-lazy-src', 'data-original', 'data-full', 'data-large']) {
          const v = img.getAttribute(k);
          if (v) out.push(v);
        }
      }
      // ссылки, ведущие на фото
      const links = Array.from(document.querySelectorAll('a[href]'));
      for (const a of links) {
        if (/s\.nomerogram\.ru.*\.jpe?g/i.test(a.href)) out.push(a.href);
      }
      return out.filter((s) => /s\.nomerogram\.ru\/photo\//i.test(s));
    });
    const photoSet = new Set();
    const isNomerogramPhoto = (u) => /^https?:\/\/s\.nomerogram\.ru\/photo\/[^"'\s<>]+\.jpe?g/i.test(u);
    for (const p of photos) {
      const clean = String(p).split('?')[0];
      if (!isNomerogramPhoto(clean)) continue;
      if (!photoSet.has(clean)) { photoSet.add(clean); result.photos.push(clean); }
    }
    // Также ищем в HTML все URL фото nomerogram
    for (const m of result.html.matchAll(/https?:\/\/s\.nomerogram\.ru\/photo\/[^"'\s<>]+\.jpe?g/gi)) {
      const clean = m[0].split('?')[0];
      if (!photoSet.has(clean)) { photoSet.add(clean); result.photos.push(clean); }
    }
    // og:image / twitter:image
    for (const m of result.html.matchAll(/<meta[^>]+(?:property|name)="(?:og:image|twitter:image)"[^>]+content="([^"]+)"/gi)) {
      const clean = m[1].split('?')[0];
      if (!isNomerogramPhoto(clean)) continue;
      if (!photoSet.has(clean)) { photoSet.add(clean); result.photos.push(clean); }
    }

    // Все ссылки
    const links = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('a[href]')).map((a) => ({
        href: a.href,
        text: (a.textContent || '').trim().slice(0, 200),
      }));
    });
    const seenLinks = new Set();
    for (const l of links) {
      if (!l.href || seenLinks.has(l.href)) continue;
      seenLinks.add(l.href);
      result.allLinks.push(l);
      // Рекламные/объявления: drom, avito, auto.ru, drive2, etc.
      if (/drom\.ru|avito\.ru|auto\.ru|drive2\.ru|cars\.ru|youla\.ru|cian\.ru/i.test(l.href)) {
        result.adLinks.push(l);
      }
      // Внутренние ссылки nomerogram.ru/e/... — страницы отдельных фото (там лежат оригиналы)
      if (/nomerogram\.ru\/(?:e|n)\//i.test(l.href) && l.href !== url && l.href !== result.url) {
        const cleanHref = l.href.split('#')[0];
        if (!result.photoPages.includes(cleanHref)) result.photoPages.push(cleanHref);
      }
    }

    // Запасной поиск ссылок на страницы отдельных фото /e/... прямо в HTML
    // (на странице /n/... это <a class="ng-item" href="https://www.nomerogram.ru/e/...">)
    for (const m of result.html.matchAll(/https?:\/\/(?:www\.)?nomerogram\.ru\/e\/[A-Za-z0-9-]+\/?/gi)) {
      const href = m[0];
      if (href.replace(/\/$/, '') !== String(result.url).replace(/\/$/, '') && !result.photoPages.includes(href)) {
        result.photoPages.push(href);
      }
    }

    // Текст страницы
    result.text = await page.evaluate(() => document.body ? document.body.innerText : '');

    // Попытка извлечь структурированные поля
    const text = result.text;
    // Год
    const yearMatch = text.match(/год\s*(?:выпуска|производства|изготовления)?[:\s]*(\d{4})/i);
    if (yearMatch) result.fields.year = Number(yearMatch[1]);
    // Пробег
    const mileageMatch = text.match(/пробег[:\s]*([\d\s]+)\s*км/i);
    if (mileageMatch) result.fields.mileage = Number(mileageMatch[1].replace(/\s/g, ''));
    // Цена
    const priceMatch = text.match(/цена[:\s]*([\d\s]+)\s*(?:руб|₽|р\.)/i);
    if (priceMatch) result.fields.price = Number(priceMatch[1].replace(/\s/g, ''));
    // Регион
    const regionMatch = text.match(/(?:регион|область|край|республика|г\.|город)[:\s]*([А-Яа-яЁё\-\s]{3,40})/i);
    if (regionMatch) result.fields.region = regionMatch[1].trim();
    // Модель/марка
    const modelMatch = text.match(/(?:марка|модель|автомобиль)[:\s]*([A-Za-zА-Яа-яЁё0-9\s\-]{3,40})/i);
    if (modelMatch) result.fields.model = modelMatch[1].trim();

  } catch (err) {
    result.error = err.message;
    result.ok = false;
  }

  return result;
}

// ---------- поиск страницы по номеру ----------
async function searchByPlate(plate) {
  const result = { found: false, url: null, method: null, error: null };

  // Метод 1: прямой поиск через форму (POST)
  // Номерограм использует POST на /search/ с полями series1, number, series2, region
  // Но есть reCAPTCHA — может не сработать. Пробуем.
  try {
    // Разбираем номер на части
    const clean = plate.replace(/\s+/g, '');
    // Формат: X123YY77 или X1234 77
    const m = clean.match(/^([АВЕКМНОРСТУХ])(\d{3,4})([АВЕКМНОРСТУХ]{2})(\d{2,3})$/);
    if (m) {
      const [, series1, number, series2, region] = m;
      await page.goto('https://nomerogram.ru/', { waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT });
      await sleep(500);

      // Заполняем форму
      await page.evaluate((s1, num, s2, reg) => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          if (el) { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }
        };
        setVal('input[name="series1"]', s1);
        setVal('input[name="number"]', num);
        setVal('input[name="series2"]', s2);
        setVal('input[name="region"]', reg);
        const btn = document.querySelector('button[type="submit"], [data-search-btn]');
        if (btn) btn.disabled = false;
      }, series1, number, series2, region);

      await sleep(500);

      // Нажимаем кнопку поиска
      const navigationPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT }).catch(() => null);
      await page.click('button[type="submit"], [data-search-btn]').catch(() => {});
      await navigationPromise;
      await sleep(2000);

      const currentUrl = page.url();
      // Если URL изменился и содержит /e/ или /n/ — нашли
      if (currentUrl.includes('/e/') || currentUrl.includes('/n/')) {
        result.found = true;
        result.url = currentUrl;
        result.method = 'form-submit';
        return result;
      }

      // Проверяем, не показана ли страница с результатами поиска
      const html = await page.content();
      const linkMatch = html.match(/href="(https?:\/\/(?:www\.)?nomerogram\.ru\/(?:e|n)\/[^"]+)"/);
      if (linkMatch) {
        result.found = true;
        result.url = linkMatch[1];
        result.method = 'form-submit-link';
        return result;
      }
    }
  } catch (err) {
    result.error = `form: ${err.message}`;
  }

  // Метод 2: поиск через Google (site:nomerogram.ru)
  // Не работает из скрипта напрямую, но можно попробовать DuckDuckGo
  try {
    const query = encodeURIComponent(`site:nomerogram.ru "${plate}"`);
    await page.goto(`https://duckduckgo.com/?q=${query}`, { waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT });
    await sleep(2000);
    const html = await page.content();
    const linkMatch = html.match(/nomerogram\.ru\/(?:e|n)\/[A-Za-z0-9-]+/);
    if (linkMatch) {
      result.found = true;
      result.url = 'https://' + linkMatch[0];
      result.method = 'duckduckgo';
      return result;
    }
  } catch (err) {
    if (!result.error) result.error = `ddg: ${err.message}`;
  }

  // Метод 3: прямой перебор URL-паттернов (маловероятно, но попробуем)
  // nomerogram использует /n/{plate-latin}-{hash}/ и /e/{id}-{hash}/
  // Без хэша не получится, но попробуем /n/{plate}/
  try {
    const latinPlate = plate.replace(/[АВЕКМНОРСТУХ]/g, (ch) => {
      const map = { 'А':'A','В':'B','Е':'E','К':'K','М':'M','Н':'H','О':'O','Р':'P','С':'C','Т':'T','У':'Y','Х':'X' };
      return map[ch] || ch;
    }).replace(/\s+/g, '').toLowerCase();
    await page.goto(`https://nomerogram.ru/n/${latinPlate}/`, { waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT });
    await sleep(1000);
    if (page.url().includes('/n/') && !page.url().includes('404')) {
      const html = await page.content();
      if (html.includes('nomerogram.ru/photo') || html.includes('Номер')) {
        result.found = true;
        result.url = page.url();
        result.method = 'direct-n';
        return result;
      }
    }
  } catch (err) {
    // ожидаемо
  }

  return result;
}

// Правдоподобное фото (для страниц /e/... — оригиналы могут лежать на других хостах: VK и т.п.)
function isLikelyPhotoUrl(url) {
  if (!url) return false;
  const clean = String(url).split('?')[0];
  if (!/\.(jpe?g|png|webp|gif)$/i.test(clean)) return false;
  if (/logo|icon|avatar|banner|sprite|flag|404|counter|tiktok|youtube|telegram|odnoklassniki|favicon|gstatic|yadro|c\.nomerogram\.ru|img-add-photo|empty\.gif/i.test(clean)) return false;
  if (clean.length < 30) return false;
  return true;
}

// ---------- сбор данных с объявления / страницы отдельного фото ----------
async function collectAdData(adUrl, opts = {}) {
  const result = { url: adUrl, ok: false, title: '', text: '', fields: {}, photos: [] };

  try {
    await page.goto(adUrl, { waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT });
    await sleep(1500);
    try {
      for (let step = 0; step < 3; step++) {
        await page.evaluate((k) => window.scrollTo(0, document.body.scrollHeight * k), (step + 1) / 3);
        await sleep(300);
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    } catch { /* ignore */ }
    result.ok = true;
    result.title = await page.title();
    result.text = await page.evaluate(() => document.body ? document.body.innerText : '');

    const html = await page.content();
    result.html = html;

    // Мёртвые страницы (404 и т.п.) — не собираем фото/поля
    if (/не существует|404|не найден|страница не найдена/i.test(result.title)) {
      result.dead = true;
      return result;
    }

    // Фото: src/srcset/data-атрибуты + ссылки на изображения + og:image
    const imgs = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('img').forEach((img) => {
        for (const attr of ['src', 'srcset', 'data-src', 'data-srcset', 'data-lazy-src', 'data-original', 'data-full', 'data-large', 'data-zoom']) {
          const v = img.getAttribute(attr);
          if (!v) continue;
          if (attr.endsWith('srcset')) {
            v.split(',').forEach((s) => { const u = s.trim().split(/\s+/)[0]; if (u) out.push(u); });
          } else {
            out.push(v);
          }
        }
      });
      document.querySelectorAll('a[href]').forEach((a) => {
        if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(a.href)) out.push(a.href);
      });
      document.querySelectorAll('[style*="background"]').forEach((el) => {
        const m = (el.getAttribute('style') || '').match(/url\(["']?([^"')]+)["']?\)/i);
        if (m) out.push(m[1]);
      });
      return out;
    });
    for (const m of html.matchAll(/<meta[^>]+(?:property|name)="(?:og:image|twitter:image)"[^>]+content="([^"]+)"/gi)) {
      imgs.push(m[1]);
    }
    for (const m of html.matchAll(/https?:\/\/s\.nomerogram\.ru\/photo\/[^"'\s<>]+\.jpe?g/gi)) {
      imgs.push(m[0]);
    }
    const photoSet = new Set();
    for (const img of imgs) {
      if (!img) continue;
      let abs = img;
      try { abs = new URL(img, adUrl).href; } catch { /* ignore */ }
      const clean = abs.split('?')[0];
      if (!isLikelyPhotoUrl(clean)) continue;
      if (!photoSet.has(clean)) { photoSet.add(clean); result.photos.push(clean); }
    }
    // Для страницы отдельного фото /e/... берём только главное (большое) фото —
    // первое s.nomerogram.ru/photo/ в DOM. Остальные — миниатюры и «похожие» фото.
    if (opts.singleMain) {
      const main = result.photos.find((u) => /s\.nomerogram\.ru\/photo\//i.test(u));
      result.photos = main ? [main] : [];
    }

    // Поля
    const text = result.text;
    const yearMatch = text.match(/(?:год выпуска|год производства|год)[:\s]*(\d{4})/i);
    if (yearMatch) result.fields.year = Number(yearMatch[1]);
    const mileageMatch = text.match(/пробег[:\s]*([\d\s]+)\s*км/i);
    if (mileageMatch) result.fields.mileage = Number(mileageMatch[1].replace(/\s/g, ''));
    const priceMatch = text.match(/([\d\s]+)\s*(?:руб|₽|р\.|рублей)/i);
    if (priceMatch) {
      const val = Number(priceMatch[1].replace(/\s/g, ''));
      if (val > 1000 && val < 100000000) result.fields.price = val;
    }
    const engineMatch = text.match(/(?:двигатель|мотор|объём|объем)[:\s]*([\d.,]+)\s*(?:л|см)/i);
    if (engineMatch) result.fields.engine = engineMatch[1];
    const powerMatch = text.match(/(\d+)\s*(?:л\.?с\.?|лс|hp|кВт)/i);
    if (powerMatch) result.fields.power = Number(powerMatch[1]);

  } catch (err) {
    result.error = err.message;
    result.ok = false;
  }

  return result;
}

// ---------- главная ----------
async function main() {
  console.log('='.repeat(70));
  console.log('  НОМЕРОГРАМ — локальный сборщик данных');
  console.log('='.repeat(70));
  console.log('');

  // Загружаем цели
  if (!existsSync(TARGETS_PATH)) {
    console.error('Файл целей не найден:', TARGETS_PATH);
    console.error('Сначала экспортируйте цели из базы данных.');
    process.exit(1);
  }

  const targetsData = JSON.parse(await readFile(TARGETS_PATH, 'utf8'));
  let targets = targetsData.targets || [];
  log(`Загружено целей: ${targets.length}`);

  // Загружаем прогресс (если resume)
  let progress = { completed: [], results: {} };
  if (RESUME && existsSync(PROGRESS_PATH)) {
    try {
      progress = JSON.parse(await readFile(PROGRESS_PATH, 'utf8'));
      log(`Прогресс: ${Object.keys(progress.results).length} уже обработано`);
    } catch { /* ignore */ }
  }

  // Фильтруем
  if (PLATE_FILTER) {
    const needle = canonPlate(PLATE_FILTER);
    const upper = PLATE_FILTER.toUpperCase();
    targets = targets.filter((t) => canonPlate(t.plate) === needle || canonPlate(t.plate).includes(needle) || (t.registryNo || '').toUpperCase() === upper);
    log(`Фильтр --plate: ${targets.length} машин`);
  }
  if (FROM > 0) targets = targets.slice(FROM);
  if (LIMIT > 0) targets = targets.slice(0, LIMIT);

  // Исключаем уже обработанные (--redo-photos возвращает те, где нет photoPageData)
  const toProcess = targets.filter((t) => {
    const prev = progress.results[t.carId];
    if (!prev) return true;
    if (!REDO_PHOTOS) return false;
    return !(Array.isArray(prev.photoPageData) && prev.photoPageData.length > 0);
  });
  log(`К обработке: ${toProcess.length} (из ${targets.length})`);
  console.log('');

  if (toProcess.length === 0) {
    log('Все цели уже обработаны. Используйте --resume для просмотра.');
    // Сохраняем финальный результат
    await saveResults(progress);
    return;
  }

  await initBrowser();

  let processed = 0;
  let found = 0;
  let notFound = 0;
  let errors = 0;
  let totalPhotos = 0;
  let totalAds = 0;

  for (let i = 0; i < toProcess.length; i++) {
    const target = toProcess[i];
    const idx = i + 1;
    console.log('-'.repeat(70));
    log(`[${idx}/${toProcess.length}] ${target.plate} (${target.registryNo}) год=${target.year} ${target.body || ''}`);

    const entry = {
      carId: target.carId,
      registryNo: target.registryNo,
      plate: target.plate,
      year: target.year,
      body: target.body,
      series: target.series,
      color: target.color,
      processedAt: new Date().toISOString(),
      status: 'pending',
      nomerogramUrl: null,
      searchMethod: null,
      photos: [],
      adLinks: [],
      photoPages: [],
      photoPageData: [],
      adData: [],
      fields: {},
      text: '',
      notes: [],
    };

    try {
      // 1. Ищем страницу
      log('  Поиск страницы...');
      const search = await searchByPlate(target.plate);

      if (!search.found) {
        entry.status = 'not-found';
        entry.notes.push('Страница не найдена на nomerogram.ru');
        notFound++;
        log('  ✗ Не найдено');
        if (search.error) log('  Ошибка поиска: ' + search.error);
      } else {
        entry.nomerogramUrl = search.url;
        entry.searchMethod = search.method;
        found++;
        log(`  ✓ Найдено: ${search.url} (метод: ${search.method})`);

        // 2. Собираем данные со страницы
        log('  Сбор данных со страницы...');
        const pageData = await collectPageData(search.url);
        entry.photos = pageData.photos;
        entry.adLinks = pageData.adLinks;
        entry.photoPages = pageData.photoPages || [];
        entry.fields = pageData.fields;
        entry.text = pageData.text.slice(0, 5000);
        entry.title = pageData.title;

        log(`  Фото: ${entry.photos.length}`);
        log(`  Ссылки на фото (/e/): ${entry.photoPages.length}`);
        log(`  Ссылки на объявления: ${entry.adLinks.length}`);
        log(`  Ссылки всего: ${pageData.allLinks.length}`);

        if (Object.keys(entry.fields).length > 0) {
          log('  Извлечённые поля:');
          for (const [k, v] of Object.entries(entry.fields)) {
            logDetail(k, v);
          }
        }

        // Показываем все ссылки (для отладки)
        if (pageData.allLinks.length > 0) {
          log('  Все ссылки на странице:');
          for (const l of pageData.allLinks.slice(0, 20)) {
            logDetail('  ', `${l.text.slice(0, 60)} → ${l.href.slice(0, 120)}`);
          }
          if (pageData.allLinks.length > 20) {
            log(`  ... и ещё ${pageData.allLinks.length - 20} ссылок`);
          }
        }

        // Показываем фрагмент текста
        if (pageData.text.length > 0) {
          log('  Текст (первые 500 символов):');
          console.log('  ' + pageData.text.slice(0, 500).replace(/\n/g, '\n  '));
        }

        totalPhotos += entry.photos.length;

        // 2b. Переходим по страницам отдельных фото (/e/...) — там лежат оригиналы
        if (entry.photoPages.length > 0) {
          log(`  Переход по ${entry.photoPages.length} страницам отдельных фото...`);
          for (let j = 0; j < entry.photoPages.length; j++) {
            const pp = entry.photoPages[j];
            log(`    [${j + 1}/${entry.photoPages.length}] ${pp}`);
            await sleep(AD_DELAY_MS);
            const ppd = await collectAdData(pp, { singleMain: true });
            entry.photoPageData.push({
              url: ppd.url,
              ok: ppd.ok,
              dead: ppd.dead || false,
              photos: ppd.photos || [],
              error: ppd.error,
            });
            if (ppd.ok && !ppd.dead) {
              let newHere = 0;
              for (const u of (ppd.photos || [])) {
                if (!entry.photos.includes(u)) { entry.photos.push(u); newHere++; }
              }
              totalPhotos += newHere;
              log(`      Фото на странице: ${(ppd.photos || []).length} (новых: ${newHere})`);
            } else {
              log(`      x Ошибка: ${ppd.error || (ppd.dead ? 'страница не существует' : 'не загружено')}`);
            }
          }
        }

        // 3. Переходим по ссылкам на объявления
        if (entry.adLinks.length > 0) {
          log(`  Переход по ${entry.adLinks.length} ссылкам на объявления...`);
          for (let j = 0; j < Math.min(entry.adLinks.length, 5); j++) {
            const ad = entry.adLinks[j];
            log(`    [${j + 1}/${entry.adLinks.length}] ${ad.href}`);
            await sleep(AD_DELAY_MS);
            const adData = await collectAdData(ad.href);
            entry.adData.push(adData);

            if (adData.ok) {
              log(`      ✓ Загружено: ${adData.title.slice(0, 80)}`);
              if (Object.keys(adData.fields).length > 0) {
                for (const [k, v] of Object.entries(adData.fields)) {
                  logDetail(`      ${k}`, v);
                }
              }
              log(`      Фото на странице объявления: ${adData.photos.length}`);
              totalAds++;
            } else {
              log(`      ✗ Ошибка: ${adData.error}`);
            }
          }
        }

        entry.status = 'found';
      }

    } catch (err) {
      entry.status = 'error';
      entry.notes.push(`Ошибка: ${err.message}`);
      errors++;
      log(`  ✗ ОШИБКА: ${err.message}`);
    }

    // Сохраняем результат
    progress.results[target.carId] = entry;
    if (!progress.completed.includes(target.carId)) progress.completed.push(target.carId);
    await writeFile(PROGRESS_PATH, JSON.stringify(progress, null, 2));

    processed++;
    log(`  Прогресс: ${processed}/${toProcess.length} (найдено: ${found}, не найдено: ${notFound}, ошибок: ${errors})`);

    // Пауза между машинами
    if (i < toProcess.length - 1) {
      await sleep(DELAY_MS);
    }
  }

  await closeBrowser();

  // Сохраняем финальный результат
  await saveResults(progress);

  // Итоговая статистика
  console.log('');
  console.log('='.repeat(70));
  console.log('  ИТОГИ');
  console.log('='.repeat(70));
  console.log(`  Обработано:     ${processed}`);
  console.log(`  Найдено:        ${found}`);
  console.log(`  Не найдено:     ${notFound}`);
  console.log(`  Ошибок:         ${errors}`);
  console.log(`  Фото собрано:   ${totalPhotos}`);
  console.log(`  Объявлений:     ${totalAds}`);
  console.log('');
  console.log(`  Результат: ${RESULTS_PATH}`);
  console.log(`  Прогресс:  ${PROGRESS_PATH}`);
  console.log('');
  console.log('Передайте файл nomerogram-local-results.json обратно для импорта.');
}

async function saveResults(progress) {
  const entries = Object.values(progress.results);
  const report = {
    generatedAt: new Date().toISOString(),
    method: 'local-browser (Puppeteer, Russian IP)',
    totals: {
      processed: entries.length,
      found: entries.filter((e) => e.status === 'found').length,
      notFound: entries.filter((e) => e.status === 'not-found').length,
      errors: entries.filter((e) => e.status === 'error').length,
      photos: entries.reduce((n, e) => n + (e.photos || []).length, 0),
      adLinks: entries.reduce((n, e) => n + (e.adLinks || []).length, 0),
    },
    entries,
  };
  await writeFile(RESULTS_PATH, JSON.stringify(report, null, 2));
  log(`Сохранено: ${entries.length} записей`);
}

main().catch(async (err) => {
  console.error('КРИТИЧЕСКАЯ ОШИБКА:', err);
  await closeBrowser();
  process.exit(1);
});
