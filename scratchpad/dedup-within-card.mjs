// Помечает точные дубликаты файлов (одинаковый md5) внутри одной карточки как disputed.
// Файл и запись БД сохраняются (soft-hide), ничего не удаляется. Лог в data/.
import { all, run } from '../server/db.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';

const LOG = 'data/dedup-within-card-log.jsonl';
const photos = all('SELECT id, car_id, url FROM photos WHERE COALESCE(disputed, 0) = 0');
const byCar = new Map();
for (const p of photos) { if (!byCar.has(p.car_id)) byCar.set(p.car_id, []); byCar.get(p.car_id).push(p); }

let marked = 0;
for (const [car, ps] of byCar) {
  const groups = new Map();
  for (const p of ps) {
    let md5 = '';
    try { md5 = createHash('md5').update(readFileSync('public' + p.url)).digest('hex'); } catch { continue; }
    if (!groups.has(md5)) groups.set(md5, []);
    groups.get(md5).push(p);
  }
  for (const [md5, list] of groups) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.id - b.id);
    for (const p of list.slice(1)) {
      run('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = ?',
        ['duplicate within card (md5)', p.id]);
      appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), action: 'dedup_within_card', photo_id: p.id, car_id: car, md5, kept: list[0].id }) + '\n');
      marked++;
    }
  }
}
console.log('marked disputed:', marked);
