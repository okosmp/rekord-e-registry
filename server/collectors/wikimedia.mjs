import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { fetchBinary, fetchJson, pause } from './http.mjs';

/**
 * Wikimedia Commons + Wikipedia — открытые источники со свободными лицензиями.
 * Commons отдаёт фото Rekord E вместе с автором и лицензией (только CC0/PD/CC BY),
 * Wikipedia — краткую справку по поколению. Оба API не требуют ключа.
 *
 * Фотографии не привязываются к случайным записям реестра: это именно модельный
 * архив, у каждого снимка остаётся автор, лицензия и ссылка на страницу файла.
 */

const API = 'https://commons.wikimedia.org/w/api.php';
const PHOTO_DIR = join(ROOT, 'public', 'images', 'commons');
const MAX_BYTES = 4 * 1024 * 1024;

const CATEGORIES = [
  { title: 'Category:Opel Rekord E1', series: 'E1' },
  { title: 'Category:Opel Rekord E2', series: 'E2' },
  { title: 'Category:Opel Rekord E', series: null },
];

const WIKI_PAGES = [
  { lang: 'ru', title: 'Opel Rekord' },
  { lang: 'en', title: 'Opel Rekord Series E' },
  { lang: 'de', title: 'Opel Rekord E' },
];

const LICENSE_OK = /^(cc0|public domain|pd[- ]|cc by(-sa)?[ -]?\d)/i;

const cleanAuthor = (html) =>
  String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

const fileYear = (title) => {
  const m = title.match(/\b(19[5-9]\d|20[0-2]\d)\b/);
  return m ? Number(m[1]) : null;
};

async function categoryFiles(category) {
  const url = `${API}?action=query&format=json&list=categorymembers&cmtype=file&cmlimit=500&cmtitle=${encodeURIComponent(category.title)}`;
  const data = await fetchJson(url, { cacheMinutes: 30 });
  return (data?.query?.categorymembers || []).map((m) => m.title);
}

async function imageInfo(titles) {
  const url = `${API}?action=query&format=json&prop=imageinfo&iiprop=url|extmetadata|size&iiurlwidth=1200&titles=${encodeURIComponent(titles.join('|'))}`;
  const data = await fetchJson(url, { cacheMinutes: 30, timeout: 45000 });
  return Object.values(data?.query?.pages || {});
}

async function downloadWithRetry(url, attempts = 4) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetchBinary(url);
    } catch (err) {
      lastError = err;
      // Wikimedia ограничивает частоту: ждём и пробуем ещё раз, без обхода лимитов.
      if (!/429|50\d/.test(err.message)) break;
      await pause(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Скачивает свободные фотографии модели. Возвращает готовые строки для
 * таблицы archive_photos и счётчики.
 */
export async function collectCommons({ limit = 80, onProgress } = {}) {
  await mkdir(PHOTO_DIR, { recursive: true });

  const candidates = [];
  const seen = new Set();
  for (const category of CATEGORIES) {
    let titles = [];
    try {
      titles = await categoryFiles(category);
    } catch (err) {
      onProgress?.(`Commons: категория ${category.title} недоступна — ${err.message}`);
      continue;
    }
    for (const title of titles) {
      if (seen.has(title)) continue;
      if (!/opel|rekord/i.test(title)) continue; // отсекаем посторонние снимки из категории
      seen.add(title);
      candidates.push({ title, series: category.series });
    }
    await pause(200);
  }

  const photos = [];
  let skipped = 0;

  for (let i = 0; i < candidates.length && photos.length < limit; i += 20) {
    const batch = candidates.slice(i, i + 20);
    let pages = [];
    try {
      pages = await imageInfo(batch.map((c) => c.title));
    } catch (err) {
      onProgress?.(`Commons: не удалось получить метаданные — ${err.message}`);
      skipped += batch.length;
      continue;
    }
    const byTitle = new Map(pages.map((p) => [p.title, p]));

    for (const candidate of batch) {
      if (photos.length >= limit) break;
      const page = byTitle.get(candidate.title);
      const info = page?.imageinfo?.[0];
      const meta = info?.extmetadata || {};
      const license = String(meta.LicenseShortName?.value || '').trim();
      if (!info || !license || !LICENSE_OK.test(license) || /nc|nd/i.test(license)) {
        skipped += 1;
        continue;
      }

      const sourceUrl = info.url;
      const thumb = info.thumburl || info.url;
      if (!thumb) {
        skipped += 1;
        continue;
      }
      const key = candidate.title;
      const hash = createHash('sha1').update(key).digest('hex').slice(0, 16);
      const filename = `${hash}.jpg`;
      const localPath = join(PHOTO_DIR, filename);
      const urlPath = `/images/commons/${filename}`;

      let bytes = null;
      if (!(await exists(localPath))) {
        try {
          const buffer = await downloadWithRetry(thumb);
          if (buffer.length > MAX_BYTES) {
            skipped += 1;
            continue;
          }
          await writeFile(localPath, buffer);
          bytes = buffer.length;
          await pause(250);
        } catch (err) {
          onProgress?.(`Commons: не скачалось ${key} — ${err.message}`);
          skipped += 1;
          continue;
        }
      }

      photos.push({
        key,
        title: key.replace(/^File:/, '').replace(/\.(jpe?g|png|webp|gif)$/i, ''),
        file: urlPath,
        page_url: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(key)}`,
        author: cleanAuthor(meta.Artist?.value) || 'автор не указан',
        license,
        license_url: String(meta.LicenseUrl?.value || ''),
        series: candidate.series,
        year: fileYear(key),
        width: Number(info.thumbwidth || info.width) || null,
        height: Number(info.thumbheight || info.height) || null,
        bytes,
        source_url: sourceUrl,
      });
    }
    await pause(250);
  }

  return { photos, skipped, detail: `Commons: ${photos.length} снимков со свободной лицензией, пропущено ${skipped}` };
}

/** Краткая справка по поколению из Wikipedia (ru / en / de). */
export async function collectWikipedia() {
  const facts = [];
  for (const page of WIKI_PAGES) {
    const url =
      `https://${page.lang}.wikipedia.org/w/api.php?action=query&format=json&redirects=1` +
      `&prop=extracts|info&inprop=url&explaintext=1&exchars=1600&titles=${encodeURIComponent(page.title)}`;
    try {
      const data = await fetchJson(url, { cacheMinutes: 120 });
      const item = Object.values(data?.query?.pages || {})[0];
      if (!item || item.missing !== undefined || !item.extract) continue;
      facts.push({
        lang: page.lang,
        title: item.title,
        url: item.fullurl || `https://${page.lang}.wikipedia.org/wiki/${encodeURIComponent(item.title)}`,
        extract: String(item.extract).replace(/\s+/g, ' ').trim(),
      });
      await pause(200);
    } catch (err) {
      facts.push({
        lang: page.lang,
        title: page.title,
        url: `https://${page.lang}.wikipedia.org/wiki/${encodeURIComponent(page.title)}`,
        extract: `Не удалось получить текст статьи: ${err.message}`,
      });
    }
  }
  return { facts, detail: `Wikipedia: ${facts.filter((f) => !f.extract.startsWith('Не удалось')).length} справок` };
}
