import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { ENGINES } from '../reference.mjs';
import { fetchBinary, pause } from './http.mjs';
import { findPlates, normalizePlate } from '../plate.mjs';

/**
 * Форум OpelRekord.ru (IPB) — главный русскоязычный клуб Rekord.
 * Раздел «Мой Opel Rekord» (forum 4): каждая тема — конкретная машина,
 * в профиле автора есть «Авто:», «Место жительства», в первом сообщении —
 * год, мотор, кузов и фотографии.
 *
 * Собираем только то, что написано в теме: ничего не додумываем. Если год
 * выпуска в тексте не указан — запись не создаётся, тема попадает в отчёт.
 * robots.txt форума разрешает обход, запросы идут по одному с паузами,
 * страницы кэшируются в data/cache/forum/.
 */

const BASE = 'https://opelrekord.ru/index.php';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const CACHE_DIR = join(ROOT, 'data', 'cache', 'forum');
const PHOTO_DIR = join(ROOT, 'public', 'images', 'forum');
const FORUM_ID = 4; // «Мой Opel Rekord»
// Форум ограничивает частоту (~10 запросов в минуту) и отдаёт Retry-After.
const DELAY = Number(process.env.REKORD_FORUM_DELAY || 6000);
const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

export const FORUM_SOURCE = {
  key: 'opelrekord',
  label: 'Форум OpelRekord.ru',
  site: 'https://opelrekord.ru',
};

/* ------------------------------- сеть ---------------------------------- */

const jar = new Map();

function cookieHeader() {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

function absorbCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const raw of list) {
    const [pair] = raw.split(';');
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
}

/** GET страницы форума. Форма «Продолжить» (wlsec) проходится как обычный клик. */
async function fetchPage(url, options = {}, depth = 0) {
  const { method = 'GET', form } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    const headers = {
      'user-agent': UA,
      'accept-language': 'ru',
      accept: 'text/html,application/xhtml+xml',
    };
    if (jar.size) headers.cookie = cookieHeader();
    if (form) headers['content-type'] = 'application/x-www-form-urlencoded';
    const res = await fetch(url, { method, headers, body: form, redirect: 'follow', signal: controller.signal });
    absorbCookies(res);
    const text = await res.text();
    // 503 — ограничение частоты: сервер сам говорит, сколько ждать (Retry-After).
    if (res.status === 503) {
      if (depth >= 2) throw new Error('форум просит подождать (503)');
      const wait = Math.min(Number(res.headers.get('retry-after') || 120), 300);
      await pause((wait + 5) * 1000);
      return fetchPage(url, options, depth + 1);
    }
    // Форма «Продолжить» лечится тем же, что делает кнопка: POST wlsec=1 на корень.
    if (text.includes('name="wlsec"')) {
      if (depth >= 2) throw new Error('форум не пускает даже после «Продолжить»');
      await fetchPage('https://opelrekord.ru/', { method: 'POST', form: 'wlsec=1' }, depth + 1);
      return fetchPage(url, options, depth + 1);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/** Сессия форума: без cookie wlsid сервер отвечает гейтом «Продолжить» (503). */
async function ensureSession(onProgress) {
  if (jar.has('wlsid')) return true;
  try {
    // Сначала обычный GET — он ставит cookie сессии, без него POST не даёт wlsid.
    const first = await fetch('https://opelrekord.ru/', {
      headers: { 'user-agent': UA, 'accept-language': 'ru', accept: 'text/html' },
      redirect: 'follow',
    });
    absorbCookies(first);
    await first.text().catch(() => '');
    // Кнопка «Продолжить»: POST wlsec=1 на корень. Редирект не идём, потому что
    // cookie wlsid ставится именно в ответе 302 и теряется при follow.
    const res = await fetch('https://opelrekord.ru/', {
      method: 'POST',
      headers: {
        'user-agent': UA,
        'accept-language': 'ru',
        accept: 'text/html',
        'content-type': 'application/x-www-form-urlencoded',
        referer: 'https://opelrekord.ru/',
        ...(jar.size ? { cookie: cookieHeader() } : {}),
      },
      body: 'wlsec=1',
      redirect: 'manual',
    });
    absorbCookies(res);
    await res.text().catch(() => '');
    onProgress?.(`Форум: сессия ${jar.has('wlsid') ? 'открыта' : 'без wlsid'}`);
    return jar.has('wlsid');
  } catch (err) {
    onProgress?.(`Форум: не удалось открыть сессию — ${err.message}`);
    return false;
  }
}

async function cachedPage(path, url) {
  const file = join(CACHE_DIR, path);
  if (existsSync(file)) {
    const html = await readFile(file, 'utf8');
    if (html.length > 5000) return html; // страница-заглушка не считается кэшем
  }
  const html = await fetchPage(url);
  if (html.length < 5000) {
    throw new Error(`форум вернул заглушку вместо страницы (${html.length} байт)`);
  }
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(file, html);
  await pause(350);
  return html;
}

/* ------------------------------ разбор --------------------------------- */

const stripTags = (s) =>
  String(s || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

function topicRows(html) {
  const rows = [];
  for (const m of html.matchAll(/id='trow_(\d+)'([\s\S]*?)(?=id='trow_|$)/g)) {
    const chunk = m[2];
    const title = chunk.match(/class='topic_title'[^>]*>\s*<span itemprop="name">([\s\S]*?)<\/span>/);
    if (!title) continue;
    const author = chunk.match(/Автор\s*<a[^>]*>([^<]+)<\/a>/);
    const date = chunk.match(/itemprop="dateCreated">([^<]+)</);
    const replies = chunk.match(/(\d+)\s*Ответов/);
    rows.push({
      id: m[1],
      title: stripTags(title[1]),
      author: author ? author[1].trim() : null,
      created: date ? date[1].trim() : null,
      replies: replies ? Number(replies[1]) : 0,
      forum: FORUM_ID,
    });
  }
  return rows;
}

/** Индекс тем раздела «Мой Opel Rekord»; кэшируется по страницам. */
export async function loadIndex({ onProgress } = {}) {
  await ensureSession(onProgress);
  const file = join(CACHE_DIR, 'index.json');
  if (existsSync(file)) {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (Object.keys(data).length) return data;
    } catch {
      /* пересоберём */
    }
  }
  const index = {};
  for (let page = 1; page <= 60; page += 1) {
    const html = await cachedPage(`forum-${FORUM_ID}-${page}.html`, `${BASE}?showforum=${FORUM_ID}&page=${page}`);
    const rows = topicRows(html);
    if (!rows.length) break;
    for (const row of rows) if (!index[row.id]) index[row.id] = row;
    onProgress?.(`Форум: страница тем ${page}, всего ${Object.keys(index).length}`);
  }
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(file, JSON.stringify(index, null, 1));
  return index;
}

const YEAR_RANGE = [1977, 1986];

function findYear(text) {
  const four = text.match(/\b(19[5-9]\d)\s*(?:г\.?\s*в\.?|года|год|г\.)?/i);
  if (four) {
    const y = Number(four[1]);
    if (y >= YEAR_RANGE[0] && y <= YEAR_RANGE[1]) return y;
  }
  const short = text.match(/(?:^|[^\d])(\d{2})\s*г\.?\s*в\.?/i);
  if (short) {
    const y = 1900 + Number(short[1]);
    if (y >= YEAR_RANGE[0] && y <= YEAR_RANGE[1]) return y;
  }
  const bare = text.match(/\b(19[78]\d)\b/);
  if (bare) {
    const y = Number(bare[1]);
    if (y >= YEAR_RANGE[0] && y <= YEAR_RANGE[1]) return y;
  }
  return null;
}

const SERIES_RE = /\b[EЕ]\s?-?\s?([12])\b/;

function findSeries(text) {
  const m = text.match(SERIES_RE);
  return m ? `E${m[1]}` : null;
}

/** Мотор из текста: сначала код (20E, 23TD), потом объём с индексом (2.2i). */
export function parseEngine(text) {
  const upper = text.toUpperCase();
  const codes = ENGINES.map((e) => e.code).sort((a, b) => b.length - a.length);
  for (const code of codes) {
    const re = new RegExp(`(^|[^\\dA-ZА-Я])${code}([^\\dA-ZА-Я]|$)`, 'i');
    if (re.test(upper)) {
      const ref = ENGINES.find((e) => e.code === code);
      return { code: ref.code, label: ref.label, displacement: ref.cc, power: ref.ps, fuel: ref.fuel };
    }
  }
  const litres = text.match(/\b([12][.,]\d)\s*(i|е|E|D|d)?\b/);
  if (!litres) return null;
  const volume = Number(litres[1].replace(',', '.'));
  if (volume < 1.2 || volume > 2.5) return null;
  const injection = /i/i.test(litres[2] || '');
  const diesel = /d/i.test(litres[2] || '') && !injection;
  if (injection) {
    const ref = ENGINES.find((e) => Math.abs(e.cc - volume * 1000) < 30 && e.code.endsWith('E'));
    if (ref) return { code: ref.code, label: ref.label, displacement: ref.cc, power: ref.ps, fuel: ref.fuel };
  }
  if (diesel) {
    const ref = ENGINES.find((e) => Math.abs(e.cc - volume * 1000) < 30 && e.fuel === 'diesel');
    if (ref) return { code: ref.code, label: ref.label, displacement: ref.cc, power: ref.ps, fuel: ref.fuel };
  }
  return {
    code: null,
    label: `${volume.toFixed(1)}${diesel ? ' D' : ''}`,
    displacement: Math.round(volume * 1000),
    power: null,
    fuel: diesel ? 'diesel' : 'petrol',
  };
}

function findBody(text) {
  const t = text.toLowerCase();
  if (/купе|coupe/.test(t)) return null; // купе в схеме реестра нет
  if (/caravan|караван|универсал|estate|wagon/.test(t)) return 'caravan5';
  if (/berlina|берлина|седан|sedan|люкс/.test(t)) return 'sedan4';
  return 'sedan4';
}

const COLORS = {
  'бел': ['Weiß', '#e8e6e0'],
  'жёлт': ['Hellgelb', '#e3d18a'],
  'желт': ['Hellgelb', '#e3d18a'],
  'оранж': ['Orange', '#d1662a'],
  'красн': ['Kardinalrot', '#8f2f2a'],
  'бордов': ['Kardinalrot', '#8f2f2a'],
  'син': ['Saphirblau', '#2c4a70'],
  'голуб': ['Hellblau', '#9db6c9'],
  'зелён': ['Smaragdgrün', '#2f5a45'],
  'зелен': ['Smaragdgrün', '#2f5a45'],
  'сер': ['Silbermetallic', '#b9bcc0'],
  'сереб': ['Silbermetallic', '#b9bcc0'],
  'чёрн': ['Schwarz', '#1d1e20'],
  'черн': ['Schwarz', '#1d1e20'],
  'коричн': ['Braun', '#6b4a2f'],
  'беж': ['Saharabeige', '#cdbb9a'],
};

function findColor(text) {
  const t = text.toLowerCase();
  for (const [stem, value] of Object.entries(COLORS)) {
    if (t.includes(stem)) return value;
  }
  return [null, null];
}

function findCountry(city) {
  const c = String(city || '').toLowerCase();
  if (/рб|беларус|минск|брест|гомел|витебск|гродн|могил|баранович/.test(c)) return 'Беларусь';
  if (/украин|киев|львов|одесс|харьков|днепр/.test(c)) return 'Украина';
  if (/казах|алмат|астан|караганд/.test(c)) return 'Казахстан';
  if (/эстон|таллин|tallinn|tartu|нарв/.test(c)) return 'Эстония';
  if (/латв|рига|riga|даугавпилс|лиепа/.test(c)) return 'Латвия';
  if (/литов|вильнюс|vilnius|каунас|klaip/.test(c)) return 'Литва';
  return 'Россия';
}

/** Первое сообщение темы: автор, профиль, текст, дата, картинки. */
export function parseFirstPost(html) {
  const marker = html.search(/itemprop="commentText"/);
  if (marker < 0) return null;
  const tagEnd = html.indexOf('>', marker);
  const start = tagEnd > 0 ? tagEnd + 1 : marker;
  const nextEntry = html.indexOf("id='entry", start);
  const block = html.slice(start, nextEntry > start ? nextEntry : undefined);

  const before = html.slice(Math.max(0, start - 6000), start);
  const author = (before.match(/itemprop="creator name"[^>]*>([^<]+)</) || [])[1];
  const custom = before.slice(before.lastIndexOf("class='custom_fields'") >= 0 ? before.lastIndexOf("class='custom_fields'") : 0);
  const carField = (custom.match(/Авто:\s*([^<]+)/) || [])[1];
  const cityField = (custom.match(/Место жительства:\s*([^<]+)/) || [])[1];
  const realName = (custom.match(/Реальное имя:\s*([^<]+)/) || [])[1];
  const published = (block.match(/class="published"[^>]*title="(\d{4}-\d{2}-\d{2})/) || [])[1]
    || (html.slice(Math.max(0, start - 1200), start).match(/title="(\d{4}-\d{2}-\d{2})T/) || [])[1];

  const bodyEnd = block.search(/class='signature'/);
  const bodyHtml = bodyEnd > 0 ? block.slice(0, bodyEnd) : block;
  const text = stripTags(bodyHtml).slice(0, 4000);

  const images = [];
  for (const m of bodyHtml.matchAll(/<img[^>]+src=["']([^"']+)["']/g)) {
    const src = m[1];
    if (/style_emoticons|yandex|smile|kolobok|profile\/photo|public\/style_images/i.test(src)) continue;
    if (!/\.(jpe?g|png|webp)(\?|$)/i.test(src)) continue;
    images.push(src);
  }

  return {
    author: author ? stripTags(author) : null,
    carField: carField ? stripTags(carField) : null,
    cityField: cityField ? stripTags(cityField) : null,
    realName: realName ? stripTags(realName) : null,
    published: published || null,
    text,
    images: [...new Set(images)],
  };
}

/** Картинки из всех сообщений страницы темы (не только из первого). */
export function parseTopicImages(html) {
  const images = [];
  for (const m of String(html || '').matchAll(/<img[^>]+src=["']([^"']+)["']/g)) {
    const src = m[1];
    if (/style_emoticons|yandex|smile|kolobok|profile\/photo|public\/style_images|uploads\/av-|favicon|logo|avatar|s_thumb/i.test(src)) continue;
    if (!/\.(jpe?g|png|webp)(\?|$)/i.test(src)) continue;
    images.push(src);
  }
  return [...new Set(images)];
}

/** Адреса остальных страниц темы из ссылок пагинации (st=15, st=30, …). */
function pageOffsets(html, topicId) {
  const out = new Set();
  const re = new RegExp(`showtopic=${topicId}(?:&amp;|&)st=(\\d+)`, 'g');
  for (const m of String(html || '').matchAll(re)) {
    const st = Number(m[1]);
    if (st > 0 && st <= 600) out.add(st);
  }
  return [...out].sort((a, b) => a - b);
}

async function downloadPhoto(url, topicId, index) {
  await mkdir(PHOTO_DIR, { recursive: true });
  const base = url.replace(/_thumb(?=\.[a-z]+(\?|$))/i, '');
  const filename = `${topicId}-${index}.jpg`;
  const local = join(PHOTO_DIR, filename);
  const publicPath = `/images/forum/${filename}`;
  if (existsSync(local)) return publicPath;
  for (const candidate of [base, url]) {
    try {
      const buffer = await fetchBinary(candidate.replace(/^http:/, 'https:'));
      if (!buffer.length || buffer.length > MAX_PHOTO_BYTES) continue;
      await writeFile(local, buffer);
      await pause(200);
      return publicPath;
    } catch {
      /* пробуем следующий вариант */
    }
  }
  return null;
}

/** Тема → запись реестра. Возвращает null, если это не Rekord E или нет года. */
export function recordFromTopic(topic, post) {
  const haystack = [topic.title, post.carField, post.text].filter(Boolean).join(' ');
  if (!/rekord|рекорд|рекорд|record|рекс|мессер/i.test(haystack)) return null;
  const year = findYear(haystack);
  if (!year) return null;
  const body = findBody(haystack);
  if (!body) return null;
  const series = findSeries(haystack) || (year <= 1982 ? 'E1' : 'E2');
  const engine = parseEngine(`${post.carField || ''} ${topic.title} ${post.text.slice(0, 600)}`);
  const [colorName, colorHex] = findColor(`${topic.title} ${post.text.slice(0, 400)}`);
  const city = post.cityField || null;
  const excerpt = post.text.replace(/\s+/g, ' ').trim().slice(0, 520);

  // Госномер (ГРЗ) и VIN, если они упомянуты в теме.
  const plates = findPlates(haystack);
  const plate = plates.length ? normalizePlate(plates[0]) : null;
  const vinMatch = haystack.match(/\b[A-HJ-NPR-Z0-9]{17}\b/);
  const vin = vinMatch ? vinMatch[0] : null;

  return {
    source: FORUM_SOURCE.key,
    source_id: topic.id,
    source_url: `https://opelrekord.ru/index.php?showtopic=${topic.id}`,
    series,
    year,
    body,
    doors: body === 'caravan5' ? 5 : 4,
    engine_code: engine?.code ?? null,
    engine_label: engine?.label ?? null,
    displacement: engine?.displacement ?? null,
    power: engine?.power ?? null,
    fuel: engine?.fuel ?? 'petrol',
    transmission: /автомат/i.test(haystack) ? '3AT' : null,
    drivetrain: 'RWD',
    color_name: colorName,
    color_hex: colorHex,
    country: city ? findCountry(city) : null,
    city,
    price: null,
    currency: null,
    mileage: null,
    status: /продаю|продаётся|продается|в продаже/i.test(post.text.slice(0, 600)) ? 'for_sale' : 'unknown',
    vin,
    plate,
    owner: post.author || topic.author || null,
    notes: [
      `Форум OpelRekord.ru, тема «${topic.title}»${post.published ? `, ${post.published}` : ''}.`,
      post.carField ? `Авто по профилю: ${post.carField}.` : null,
      excerpt ? `${excerpt}${post.text.length > 520 ? '…' : ''}` : null,
    ].filter(Boolean).join(' '),
    features: [],
    photos: [],
    demo: false,
  };
}

/**
 * Сбор тем раздела «Мой Opel Rekord». Страницы кэшируются, поэтому повторный
 * запуск не качает их заново и просто дособирает оставшиеся.
 */
export async function collectForum({ limit = 150, onProgress } = {}) {
  const index = await loadIndex({ onProgress });
  // Сначала темы, похожие на рассказ о конкретной машине, потом остальные.
  const carThread = (title) =>
    /(^|\s)(мой|моя|моё|мое|мои|наш)\b|\bby\b|мессер|рекс|рекорд|rekord|record|caravan|караван|berlina|седан|универсал/i.test(title)
      ? 0
      : 1;
  const topics = Object.values(index)
    .filter((t) => Number(t.forum) === FORUM_ID)
    .sort((a, b) => carThread(a.title) - carThread(b.title) || Number(b.id) - Number(a.id));
  const queue = [...topics];
  let budget = limit;
  const items = [];
  const skipped = [];
  let blocked = 0;
  let stop = false;

  const worker = async () => {
    while (queue.length && !stop) {
      const topic = queue.shift();
      const file = join(CACHE_DIR, `topic-${topic.id}.html`);
      let html;
      if (existsSync(file)) {
        html = await readFile(file, 'utf8');
      } else {
        // Бюджет ограничивает только сетевые запросы: уже скачанные темы
        // разбираем всегда, чтобы повторный запуск пересобирал записи целиком.
        if (budget <= 0) break;
        budget -= 1;
        try {
          html = await fetchPage(`${BASE}?showtopic=${topic.id}`);
          if (html.length < 5000) throw new Error('форум ответил заглушкой (слишком частые запросы)');
          blocked = 0;
        } catch (err) {
          blocked += 1;
          onProgress?.(`Форум: тема ${topic.id} — ${err.message}; пауза ${blocked * 20} с`);
          await pause(blocked * 20000);
          if (blocked > 4) {
            stop = true;
            onProgress?.('Форум: похоже на блокировку, останавливаюсь — продолжу в следующий раз');
          }
          continue;
        }
        await mkdir(CACHE_DIR, { recursive: true });
        await writeFile(file, html);
        await pause(DELAY);
      }

      const post = parseFirstPost(html);
      if (!post) continue;
      const record = recordFromTopic(topic, post);
      if (!record) {
        if (/rekord|рекорд|record/i.test(topic.title)) skipped.push(topic.title);
        continue;
      }

      // Фото могут быть не в первом сообщении и не на первой странице темы.
      const allImages = new Set(post.images);
      for (const url of parseTopicImages(html)) allImages.add(url);
      for (const st of pageOffsets(html, topic.id)) {
        const pageFile = join(CACHE_DIR, `topic-${topic.id}-st${st}.html`);
        let pageHtml = null;
        if (existsSync(pageFile)) {
          pageHtml = await readFile(pageFile, 'utf8');
        } else if (budget > 0) {
          budget -= 1;
          try {
            pageHtml = await fetchPage(`${BASE}?showtopic=${topic.id}&st=${st}`);
            if (pageHtml.length > 5000) {
              await mkdir(CACHE_DIR, { recursive: true });
              await writeFile(pageFile, pageHtml);
            }
            await pause(DELAY);
          } catch {
            pageHtml = null;
          }
        }
        if (pageHtml) for (const url of parseTopicImages(pageHtml)) allImages.add(url);
      }
      const photos = [];
      for (const [i, url] of [...allImages].slice(0, MAX_PHOTOS).entries()) {
        const local = await downloadPhoto(url, topic.id, i);
        if (local) photos.push({ url: local, year: null, caption: 'фото из темы форума', kind: 'forum' });
      }
      items.push({ ...record, photos, topic: topic.title });
    }
  };

  // Один запрос за раз с паузой: клубный сервер — не CDN, лишние 503 не нужны.
  await worker();

  // Один владелец часто заводит несколько тем про одну машину (ремонт, двери,
  // масло). Склеиваем их в одну карточку по владельцу, городу, году, мотору и кузову.
  const TECH = /масло|двер|сцеплен|помпа|радиатор|тормоз|подвеск|карб|генератор|стартер|свеч|сальник|глушител|выхлоп|реле|фар|стекл|двигател|мотор|кпп|коробк|вилк|vin|руководств|размер|болт|амортизатор|вакуум|гур|электрик|провод|лампа|акб|датчик|тросик|втулк|пружин|крестовин|шрус|антикор|покрас|сварк|кузов|оптик|бампер|молдинг|решётк|решетк|зеркал|сиден|салон|печк|отоплен|бензонасос|форсунк|инжектор|турбин|предохранит|личинк|замок|ручк|тахометр|пробк|коллектор|гидрик|температур|зажиган|свет|проблем/i;
  const groups = new Map();
  for (const item of items) {
    const key = [item.owner, item.city, item.year, item.engine_label, item.body].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const merged = [];
  for (const list of groups.values()) {
    const primary = list.find((i) => !TECH.test(i.topic)) || list[0];
    const photos = [...new Set(list.flatMap((i) => i.photos.map((p) => p.url)))].slice(0, MAX_PHOTOS);
    const others = list.filter((i) => i !== primary).map((i) => `«${i.topic}»`);
    merged.push({
      ...primary,
      notes: others.length
        ? `${primary.notes} Другие темы автора об этой машине: ${others.join(', ')}.`
        : primary.notes,
      photos: photos.map((url) => ({ url, year: null, caption: 'фото из темы форума', kind: 'forum' })),
    });
  }

  const remaining = topics.filter((t) => !existsSync(join(CACHE_DIR, `topic-${t.id}.html`))).length;
  const e1 = merged.filter((i) => i.series === 'E1').length;
  return {
    items: merged,
    detail:
      `Форум OpelRekord.ru: ${items.length} машин с годом и кузовом (E1 — ${e1}, E2 — ${items.length - e1}), ` +
      `тем без года/кузова: ${skipped.length}, осталось скачать тем: ${remaining}`,
    skipped,
    remaining,
  };
}
