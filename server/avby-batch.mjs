#!/usr/bin/env node
// Импорт объявлений av.by из архивных копий Wayback Machine.
//
//   npm run avby                     # все доступные снимки страницы модели
//   npm run avby -- --limit=4        # только последние 4 снимка
//   npm run avby -- --dry-run        # посчитать без записи в базу
//
// Сайт av.by закрыт WAF (468/423), поэтому источником служит архивная копия
// страницы cars.av.by/opel/rekord: карточки содержат год, кузов, двигатель,
// пробег, цену, город и фото объявления.

import { collectAvbyArchive } from './collectors/avby.mjs';
import { normalizeRecord } from './importer/normalize.mjs';
import { applyRecord, stats } from './store.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const limitArg = args.find((a) => a.startsWith('--limit='))?.split('=')[1];
const maxSnapshots = Number(limitArg) || 12;

const log = (...parts) => console.log(new Date(Date.now() + 3*3600000).toISOString().slice(11, 19), ...parts);

log(`av.by: архив Wayback, снимков не больше ${maxSnapshots}${dryRun ? ' (без записи)' : ''}`);

let added = 0;
let updated = 0;
let unchanged = 0;
let errors = 0;

try {
  const result = await collectAvbyArchive({ maxSnapshots, onProgress: log });
  for (const line of result.logs) log(line);
  log(result.detail);

  for (const item of result.items) {
    const { record, errors: problems } = normalizeRecord(item, { source: 'avby' });
    if (problems.length) {
      errors += 1;
      log(`! ${item.source_id}: ${problems.join('; ')}`);
      continue;
    }
    if (dryRun) {
      log(`· ${record.year} ${record.body} ${record.displacement || ''} ${record.city || ''} — ${item.source_url}`);
      continue;
    }
    try {
      const res = applyRecord(record, { note: 'av.by, архивная копия Wayback' });
      if (res.action === 'created') added += 1;
      else if (res.action === 'updated') updated += 1;
      else unchanged += 1;
      if (res.action !== 'skipped') log(`${res.action === 'created' ? '+' : '~'} ${res.registryNo}`);
    } catch (err) {
      errors += 1;
      log(`✕ ${item.source_id}: ${err.message}`);
    }
  }

  const totals = stats();
  log(`итог: +${added} новых, ~${updated} обновлено, ${unchanged} без изменений, ошибок ${errors}; в базе ${totals.total}`);
} catch (err) {
  console.error(`Сбор не удался: ${err.message}`);
  process.exit(1);
}
