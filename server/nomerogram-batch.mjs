#!/usr/bin/env node
// Пакетный сбор страниц Nomerogram.ru по уже известным госномерам реестра.
//
//   node server/nomerogram-batch.mjs                 # скан архива + импорт + отчёт
//   node server/nomerogram-batch.mjs --limit 400     # ограничить число страниц скана
//   node server/nomerogram-batch.mjs --import-only   # без скана, только по готовому индексу
//   node server/nomerogram-batch.mjs --no-import     # только отчёт, без записи фото
//
// Отчёт: data/nomerogram-report.json, список — в stdout.

import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { DATA_DIR, all } from './db.mjs';
import { addPhoto, getCar } from './store.mjs';
import { canonPlate, scanArchive, loadIndex, fetchArchivedPage } from './collectors/nomerogram-archive.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
};

const cacheDir = join(DATA_DIR, 'cache');
const log = (msg) => console.log(`[${new Date(Date.now() + 3*3600000).toISOString().slice(11, 19)}] ${msg}`);

async function probeDirect() {
  try {
    const res = await fetch('https://nomerogram.ru/', {
      headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36' },
      signal: AbortSignal.timeout(15000),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  }
}

async function main() {
  const cars = all(
    `SELECT id, registry_no, plate, source, year FROM cars
     WHERE plate IS NOT NULL AND trim(plate) <> '' ORDER BY plate`,
  );
  log(`Машин с госномером: ${cars.length}`);

  const direct = await probeDirect();
  log(direct.ok
    ? 'Прямой доступ к nomerogram.ru открыт'
    : `Прямой доступ к nomerogram.ru закрыт (${direct.status || direct.error}) — используем архив`);

  if (!flag('import-only')) {
    const scan = await scanArchive({
      cacheDir,
      concurrency: value('concurrency', 10),
      limit: value('limit', 0),
      log,
    });
    log(`Архив: обработано ${scan.scanned}, номеров в индексе ${Object.keys(scan.index.pages).length}`);
  }

  const index = await loadIndex(cacheDir);
  log(`Индекс: ${Object.keys(index.pages).length} номеров`);

  // Сколько страниц архива уже разобрано из всего списка CDX.
  let scanned = 0;
  let pagesTotal = 0;
  try {
    const doneText = await readFile(join(cacheDir, 'nomerogram-done.txt'), 'utf8');
    scanned = doneText.split('\n').filter(Boolean).length;
  } catch { /* скан ещё не начинался */ }
  try {
    const cdx = JSON.parse(await readFile(join(cacheDir, 'nomerogram-cdx.json'), 'utf8'));
    pagesTotal = (cdx.pages || []).length;
  } catch { /* списка CDX нет */ }

  // Вердикты поискового этапа (Google/веб-поиск): какие номера вообще не имеют
  // страницы в Номерограме. Файл готовится отдельно, т.к. поисковики не
  // обслуживают серверные запросы.
  let searchVerdicts = {};
  try {
    const raw = JSON.parse(await readFile(join(DATA_DIR, 'nomerogram-search.json'), 'utf8'));
    searchVerdicts = raw.results || {};
  } catch { /* поиск ещё не выполнялся */ }

  const entries = [];
  for (const car of cars) {
    const key = canonPlate(car.plate);
    const hit = index.pages[key];
    const base = {
      plate: car.plate,
      carId: car.id,
      registryNo: car.registry_no,
      year: car.year,
      source: car.source,
    };
    if (!hit) {
      const verdict = searchVerdicts[car.plate];
      if (verdict && verdict.status === 'not-found') {
        entries.push({
          ...base,
          status: 'not-in-nomerogram',
          note: 'поиск по номеру не нашёл страницу в Номерограме',
        });
      } else if (verdict && verdict.status === 'found' && verdict.url) {
        entries.push({
          ...base,
          status: 'page-known-no-archive',
          pageUrl: verdict.url,
          note: 'страница есть, но архивной копии нет — фото недоступны (сайт отдаёт 403)',
        });
      } else {
        entries.push({
          ...base,
          status: 'not-checked',
          note: 'страница не найдена ни в архиве, ни поиском; архив просканирован не полностью',
        });
      }
      continue;
    }
    const page = await fetchArchivedPage(hit);
    if (!page.ok) {
      entries.push({ ...base, status: 'fetch-failed', region: hit.region, pageUrl: hit.url, note: page.error });
      continue;
    }
    const current = getCar(car.id);
    const known = new Set((current?.photos || []).map((p) => p.url));
    const fresh = page.photos.filter((u) => !known.has(u));
    let added = 0;
    if (!flag('no-import')) {
      for (const url of fresh) {
        try {
          addPhoto(car.id, { url, caption: 'Nomerogram.ru' });
          added++;
        } catch { /* пропускаем сбойную ссылку */ }
      }
    }
    entries.push({
      ...base,
      status: added > 0 ? 'imported' : fresh.length ? 'importable' : 'already-imported',
      region: page.region || hit.region,
      photos: page.photos.length,
      added,
      pageUrl: hit.url,
      archiveUrl: page.archiveUrl,
    });
    if (added > 0) log(`${car.plate}: +${added} фото (${page.region || hit.region})`);
  }

  const count = (s) => entries.filter((e) => e.status === s).length;
  const report = {
    generatedAt: new Date().toISOString(),
    archive: { plates: Object.keys(index.pages).length, scanned, pages: pagesTotal, directAccess: direct },
    totals: {
      plates: entries.length,
      imported: count('imported') + count('already-imported'),
      photosAdded: entries.reduce((n, e) => n + (e.added || 0), 0),
      notInNomerogram: count('not-in-nomerogram'),
      pageKnownNoArchive: count('page-known-no-archive'),
      notChecked: count('not-checked'),
      fetchFailed: count('fetch-failed'),
    },
    entries,
  };
  const reportPath = join(DATA_DIR, 'nomerogram-report.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2));

  const width = Math.max(...entries.map((e) => e.plate.length), 5);
  for (const e of entries) {
    const tail = e.status === 'imported' || e.status === 'already-imported'
      ? `${e.region || '—'}, фото ${e.photos ?? 0} (+${e.added ?? 0})`
      : e.note || '';
    console.log(`${e.plate.padEnd(width)}  ${e.status.padEnd(16)} ${tail}`);
  }
  console.log(`\nИтого: номеров ${report.totals.plates}, найдено и импортировано ${report.totals.imported},`
    + ` фото добавлено ${report.totals.photosAdded}, нет страницы в Номерограме ${report.totals.notInNomerogram},`
    + ` страница без архива ${report.totals.pageKnownNoArchive}, не проверено ${report.totals.notChecked},`
    + ` ошибок загрузки ${report.totals.fetchFailed}`);
  console.log(`Отчёт: ${reportPath}`);
}

main().catch((err) => {
  console.error('Ошибка:', err);
  process.exit(1);
});
