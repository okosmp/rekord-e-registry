import { all, get, run, carRow } from './db.mjs';

const cars = all('SELECT * FROM cars').map(carRow);
let updated = 0;
for (const c of cars) {
  const set = new Set();
  if (c.source) set.add(c.source);
  const changes = all('SELECT field, old_value, new_value FROM changes WHERE car_id = ? AND field = ?', [c.id, 'source']);
  for (const ch of changes) {
    if (ch.old_value) set.add(ch.old_value);
    if (ch.new_value) set.add(ch.new_value);
  }
  const sources = [...set].filter(Boolean);
  const final = sources.length ? sources : (c.source ? [c.source] : []);
  if (JSON.stringify(final) !== JSON.stringify(c.sources || [])) {
    run('UPDATE cars SET sources = ? WHERE id = ?', [JSON.stringify(final), c.id]);
    updated++;
  }
}
console.log(`backfilled ${updated} of ${cars.length} cars`);