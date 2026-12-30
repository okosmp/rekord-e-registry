import { collectForum } from './collectors/opelrekord.mjs';
import { normalizeRecord } from './importer/normalize.mjs';
import { applyRecord, stats } from './store.mjs';

/**
 * Долгий обход раздела «Мой Opel Rekord» на форуме OpelRekord.ru.
 * Работает порциями: каждые 20 новых тем сразу попадают в базу, поэтому
 * реестр пополняется по ходу обхода, а обрыв не теряет собранное.
 * Страницы кэшируются в data/cache/forum/, повторный запуск продолжает с места.
 *
 *   REKORD_FORUM_LIMIT=700 node server/forum-crawl.mjs
 */

const budget = Number(process.env.REKORD_FORUM_LIMIT || 700);
const BATCH = Number(process.env.REKORD_FORUM_BATCH || 20);
const log = (...args) => console.log(new Date(Date.now() + 3*3600000).toISOString().slice(11, 19), ...args);

log(`старт обхода форума: всего запросов ${budget}, порция ${BATCH} тем`);

let spent = 0;
let added = 0;
let updated = 0;
let unchanged = 0;
let errors = 0;
let remaining = null;

while (spent < budget) {
  const result = await collectForum({
    limit: Math.min(BATCH, budget - spent),
    onProgress: (line) => log(line),
  });
  spent += Math.min(BATCH, budget - spent);
  remaining = result.remaining;

  for (const item of result.items) {
    const { record, errors: problems } = normalizeRecord(item, { source: 'opelrekord' });
    if (problems.length) {
      errors += 1;
      log(`! ${item.source_id}: ${problems.join('; ')}`);
      continue;
    }
    try {
      const res = applyRecord(record, { note: 'Форум OpelRekord.ru' });
      if (res.action === 'created') added += 1;
      else if (res.action === 'updated') updated += 1;
      else unchanged += 1;
    } catch (err) {
      errors += 1;
      log(`✕ ${item.source_id}: ${err.message}`);
    }
  }

  const totals = stats();
  log(
    `порция готова: +${added} новых, ~${updated} обновлено, ${unchanged} без изменений, ` +
      `ошибок ${errors}; в базе ${totals.total}, в России и СНГ ${totals.cis}; осталось тем ${remaining}`,
  );

  if (!remaining) break;
  if (result.items.length === 0 && spent >= budget) break;
}

log('обход завершён');
