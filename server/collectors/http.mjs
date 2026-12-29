import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { DATA_DIR } from '../db.mjs';

export const USER_AGENT =
  'RekordERegistry/1.0 (open-data collector; contact: registry owner) node-fetch';

const CACHE_DIR = join(DATA_DIR, 'cache');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cachePath(url) {
  const hash = createHash('sha1').update(url).digest('hex');
  return join(CACHE_DIR, `${hash}.json`);
}

/**
 * Вежливый GET JSON: таймаут, User-Agent, необязательный кэш на диск.
 * Никаких обходов защиты — только открытые API.
 */
export async function fetchJson(url, options = {}) {
  const { timeout = 30000, cacheMinutes = 0, headers = {}, method = 'GET', body } = options;
  const useCache = method === 'GET' && cacheMinutes > 0;
  const path = cachePath(url);
  if (useCache) {
    try {
      const cached = JSON.parse(await readFile(path, 'utf8'));
      if (Date.now() - cached.savedAt < cacheMinutes * 60000) return cached.data;
    } catch {
      /* кэша нет — идём в сеть */
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        'user-agent': USER_AGENT,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${text ? ` — ${text.slice(0, 160)}` : ''}`);
    }
    const data = await res.json();
    if (useCache) {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(path, JSON.stringify({ savedAt: Date.now(), data })).catch(() => {});
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBinary(url, options = {}) {
  const { timeout = 45000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'image/*' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    if (!/^image\//i.test(type)) throw new Error(`ожидалось изображение, получено ${type || '?'}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/** Пауза между запросами к одному и тому же API. */
export async function pause(ms = 250) {
  await sleep(ms);
}

export function ensureDir(path) {
  return mkdir(dirname(path), { recursive: true });
}
