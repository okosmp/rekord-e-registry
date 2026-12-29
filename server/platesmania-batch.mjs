#!/usr/bin/env node
// Импорт дампа PlatesMania (avto-nomer.ru) в реестр.
//
//   npm run platesmania                # все data/inbox/platesmania-*.json
//   npm run platesmania -- --file=...  # один файл
//   npm run platesmania -- --dry-run   # только посчитать, без записи
//
// Дамп выгружается из облачного браузера: сайт закрыт Cloudflare, поэтому
// серверный обход невозможен, а карточки раздела «Opel Rekord» сохраняются
// в JSON и разбираются здесь.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, run } from './db.mjs';
import { importPlatesmaniaRows } from './collectors/platesmania.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const refreshPhotos = args.includes('--refresh-photos');
const fileArg = args.find((a) => a.startsWith('--file='))?.split('=')[1];

const INBOX = join(DATA_DIR, 'inbox');
const files = fileArg
  ? [fileArg.includes('/') ? fileArg : join(INBOX, fileArg)]
  : readdirSync(INBOX).filter((f) => /^platesmania-cards.*\.json$/.test(f)).map((f) => join(INBOX, f));

if (!files.length) {
  console.error(`Нет файлов дампа в ${INBOX}. Положите туда platesmania-cards.json.`);
  process.exit(1);
}

const byPage = new Map();
for (const file of files) {
  let rows;
  try {
    rows = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`Не читается ${file}: ${err.message}`);
    continue;
  }
  if (!Array.isArray(rows)) {
    console.error(`Пропуск ${file}: ожидался массив карточек.`);
    continue;
  }
  let added = 0;
  for (const row of rows) {
    if (!row || !row.page) continue;
    if (!byPage.has(row.page)) added += 1;
    byPage.set(row.page, row);
  }
  console.log(`${file}: ${rows.length} карточек, новых ${added}`);
}

// Карта «страница → точный адрес фото» (её снимает браузер со страниц: у старых
// снимков путь не выводится из даты).
const imageMapFile = join(DATA_DIR, 'inbox', 'platesmania-images.json');
const imageMap = existsSync(imageMapFile) ? JSON.parse(readFileSync(imageMapFile, 'utf8')) : null;

const rows = [...byPage.values()];
if (!dryRun && refreshPhotos) {
  const removed = run("DELETE FROM photos WHERE car_id IN (SELECT id FROM cars WHERE source = 'platesmania')");
  console.log(`Обновление галерей: удалено старых фото — ${removed.changes ?? 0}`);
}
const report = importPlatesmaniaRows(rows, { dryRun, imageMap });
report.generated_at = new Date().toISOString();
report.files = files;
report.dry_run = dryRun;

const out = join(DATA_DIR, 'platesmania-report.json');
report.photos_with_known_url = imageMap ? rows.filter((r) => imageMap[r.page]).length : 0;
writeFileSync(out, JSON.stringify(report, null, 2));

console.log('');
for (const line of report.log) console.log(line);
console.log(`С точным годом: ${report.year_known}, только по поколению: ${report.year_from_generation}`);
console.log(`Страны: ${Object.entries(report.by_country).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`Отчёт: ${out}`);
