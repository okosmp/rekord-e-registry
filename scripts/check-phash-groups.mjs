import { all } from '../server/db.mjs';

const rows = all("SELECT id,car_id,phash,url FROM photos WHERE phash IS NOT NULL AND phash != ''");
const by = new Map();
for (const r of rows) { if (!by.has(r.phash)) by.set(r.phash, []); by.get(r.phash).push(r); }
const groups = [...by.values()].filter(a => new Set(a.map(x => x.car_id)).size > 1);
console.log('groups', groups.length);
let diff = 0;
for (const g of groups) {
  const plates = g.map(x => { const c = all('SELECT plate FROM cars WHERE id=?', [x.car_id])[0]; return c ? c.plate : '?'; });
  const uniq = [...new Set(plates)];
  if (uniq.length > 1) diff++;
}
console.log('groups with different plates:', diff);
for (const g of groups.slice(0, 10)) {
  const info = g.map(x => { const c = all('SELECT registry_no,plate FROM cars WHERE id=?', [x.car_id])[0]; return x.id + ':' + (c ? c.registry_no + ' ' + c.plate : '?'); });
  console.log(info.join(' | '));
}