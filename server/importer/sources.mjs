import { readdir, readFile, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from '../db.mjs';
import { parseCsv } from './csv.mjs';
import { collectKufar, KUFAR_SOURCE } from '../collectors/kufar.mjs';
import { collectForum, FORUM_SOURCE } from '../collectors/opelrekord.mjs';
import { collectOldcarfoto, OLDCARFOTO_SOURCE } from '../collectors/oldcarfoto.mjs';
import { collectDrive2, DRIVE2_SOURCE } from '../collectors/drive2.mjs';
import { collectAutoRia, AUTORIA_SOURCE } from '../collectors/autoria.mjs';

export const INBOX_DIR = join(DATA_DIR, 'inbox');
const PROCESSED_DIR = join(INBOX_DIR, 'processed');
const QUERY = process.env.REKORD_QUERY || 'Opel Rekord E';

export function inboxDir() {
  return INBOX_DIR;
}

async function readInbox() {
  await mkdir(INBOX_DIR, { recursive: true });
  const files = (await readdir(INBOX_DIR)).filter((f) => /\.(json|csv)$/i.test(f));
  const items = [];
  const consumed = [];
  for (const file of files) {
    const text = await readFile(join(INBOX_DIR, file), 'utf8');
    let parsed;
    if (/\.json$/i.test(file)) {
      const data = JSON.parse(text);
      parsed = Array.isArray(data) ? data : data.items || data.cars || data.records || [];
    } else {
      parsed = parseCsv(text).rows;
    }
    for (const row of parsed) items.push({ ...row, source: row.source || 'import' });
    consumed.push(file);
  }
  return { items, consumed, detail: consumed.length ? `Файлы: ${consumed.join(', ')}` : 'Папка пуста' };
}

async function archiveInbox(files) {
  if (!files?.length) return;
  await mkdir(PROCESSED_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const file of files) {
    await rename(join(INBOX_DIR, file), join(PROCESSED_DIR, `${stamp}__${file}`)).catch(() => {});
  }
}

async function fetchJson(url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': 'RekordERegistry/1.0 (+registry importer)',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data) ? data : data.items || data.cars || data.records || [];
  } finally {
    clearTimeout(timer);
  }
}

async function feedAdapter() {
  const url = process.env.REKORD_FEED_URL;
  const items = await fetchJson(url);
  return { items, detail: `Фид: ${url}` };
}

function proxyAdapter(source) {
  const base = process.env.REKORD_PROXY_URL;
  return async () => {
    const items = await fetchJson(base, { source, query: QUERY, limit: 100 });
    return { items, detail: `Прокси-эндпоинт для ${source}` };
  };
}

/** Все источники: локальные работают сразу, внешние — только через прокси/фид. */
export function adapters() {
  const list = [
    {
      key: 'inbox',
      label: 'Папка data/inbox',
      site: '',
      kind: 'local',
      description: 'Положите .json или .csv в data/inbox — файл будет импортирован и перемещён в processed/.',
      enabled: true,
      run: readInbox,
      after: archiveInbox,
    },
    {
      key: KUFAR_SOURCE.key,
      label: KUFAR_SOURCE.label,
      site: KUFAR_SOURCE.site,
      kind: 'open',
      description:
        'Публичный поиск объявлений Kufar (Беларусь) без ключа и без обхода защиты: ' +
        'категория «легковые авто», запрос «Opel Rekord», годы 1977–1986. ' +
        'Даёт реальные машины из СНГ: город, цена в BYN, пробег, цвет и фото объявления. ' +
        'Отключается переменной REKORD_KUFAR=0.',
      enabled: process.env.REKORD_KUFAR !== '0',
      reason: 'отключён через REKORD_KUFAR=0',
      run: () => collectKufar(),
    },
    {
      key: FORUM_SOURCE.key,
      label: FORUM_SOURCE.label,
      site: FORUM_SOURCE.site,
      kind: 'open',
      description:
        'Главный русскоязычный клуб Rekord. Раздел «Мой Opel Rekord»: в каждой теме — конкретная ' +
        'машина, профиль автора с «Авто:» и городом, год, мотор, кузов и фотографии из темы. ' +
        'Собираем только то, что написано в теме; темы без года в запись не попадают.',
      enabled: process.env.REKORD_FORUM !== '0',
      reason: 'отключён через REKORD_FORUM=0',
      run: () => collectForum({ limit: Number(process.env.REKORD_FORUM_SYNC_LIMIT || 20) }),
    },
    {
      key: OLDCARFOTO_SOURCE.key,
      label: OLDCARFOTO_SOURCE.label,
      site: OLDCARFOTO_SOURCE.site,
      kind: 'open',
      description:
        'Фотогалерея старых автомобилей по госномерам и регионам: Opel Rekord E1/E2 — ' +
        'гос. номер, регион, год выпуска, номер кузова и фотографии. Только машины из СНГ.',
      enabled: process.env.REKORD_OLDCAFOTO !== '0',
      reason: 'отключён через REKORD_OLDCAFOTO=0',
      run: () => collectOldcarfoto(),
    },
    {
      key: DRIVE2_SOURCE.key,
      label: DRIVE2_SOURCE.label,
      site: DRIVE2_SOURCE.site,
      kind: 'open',
      description:
        'Социальная сеть автомобилистов Drive2.ru: бортовые журналы Opel Rekord E с годом, ' +
        'двигателем, мощностью, КПП, приводом, городом владельца и фотографиями на CDN. ' +
        'Берём только машины из России и СНГ по адресу владельца. ' +
        'Отключается переменной REKORD_DRIVE2=0.',
      enabled: process.env.REKORD_DRIVE2 !== '0',
      reason: 'отключён через REKORD_DRIVE2=0',
      run: () => collectDrive2(),
    },
    {
      key: AUTORIA_SOURCE.key,
      label: AUTORIA_SOURCE.label,
      site: AUTORIA_SOURCE.site,
      kind: 'open',
      description:
        'Открытые объявления о продаже Opel Rekord E на Auto.RIA (Украина): год, госномер, ' +
        'город, кузов, объём двигателя и фотографии объявления. Только машины 1977–1986. ' +
        'Отключается переменной REKORD_AUTORIA=0.',
      enabled: process.env.REKORD_AUTORIA !== '0',
      reason: 'отключён через REKORD_AUTORIA=0',
      run: () => collectAutoRia(),
    },
    {
      key: 'feed',
      label: 'Внешний JSON-фид',
      site: '',
      kind: 'http',
      description: 'URL в переменной REKORD_FEED_URL. Ожидается массив записей или {items:[...]}.',
      enabled: !!process.env.REKORD_FEED_URL,
      reason: 'не задан REKORD_FEED_URL',
      run: feedAdapter,
    },
  ];

  const external = [
    ['drom', 'Drom.ru', 'https://www.drom.ru'],
    ['avito', 'Avito', 'https://www.avito.ru'],
    ['auto_ru', 'Auto.ru', 'https://auto.ru'],
    ['carspotter', 'Carspotter', '' ],
    ['nomerogram', 'Nomerogram.ru', 'https://nomerogram.ru' ],
  ];

  for (const [key, label, site] of external) {
    const enabled = !!process.env.REKORD_PROXY_URL;
    const extra = key === 'nomerogram'
      ? 'Сбор по госномеру: по номеру машины на сайте накапливаются фотографии разных лет, ' +
        'что позволяет отслеживать изменения машины во времени. Доступ к поиску требует входа на сайт, ' +
        'поэтому автоматический сбор идёт через ваш сборщик (REKORD_PROXY_URL) или через импорт CSV/JSON. ' +
        'Без прокси реестр даёт прямые ссылки для ручной проверки по номеру.'
      : 'Подключаются через ваш сборщик (REKORD_PROXY_URL), внешний JSON-фид (REKORD_FEED_URL), ' +
        'импорт CSV/JSON или по госномеру через открытые базы (OldCarFoto, Nomerogram, AvtoBot). ' +
        'Извлечённые записи приходят в том же формате, что и ручной импорт.';
    list.push({
      key,
      label,
      site,
      kind: 'external',
      description: extra,
      enabled,
      reason: 'не задан REKORD_PROXY_URL',
      run: proxyAdapter(key),
    });
  }

  return list;
}

export function sourceStatus() {
  return adapters().map(({ key, label, site, kind, description, enabled, reason }) => ({
    key, label, site, kind, description, enabled, reason,
  }));
}
