if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { all, run } from '../server/db.mjs';
import { appendFileSync } from 'node:fs';

const rows = all("SELECT id, car_id, phash FROM photos WHERE phash IS NOT NULL AND phash != ''");
const by = new Map();
for (const r of rows) { if (!by.has(r.phash)) by.set(r.phash, []); by.get(r.phash).push(r); }
const groups = [...by.values()].filter(a => new Set(a.map(x=>x.car_id)).size > 1);

let moved=0, deleted=0, skipped=0;
for (const g of groups) {
  // target car = the car_id with most photos in this group
  const counts = new Map();
  for (const p of g) counts.set(p.car_id, (counts.get(p.car_id)||0)+1);
  let target = g[0].car_id, max = 0;
  for (const [cid,n] of counts) { if (n > max) { max=n; target=cid; } }
  // if tie, prefer the car with a plate matching... just use first
  for (const p of g) {
    if (p.car_id === target) continue;
    const cur = all('SELECT car_id FROM photos WHERE id=?', [p.id])[0];
    if (!cur || cur.car_id !== p.car_id) { skipped++; continue; }
    // reassign (move) instead of delete, to avoid data loss
    run('UPDATE photos SET car_id = ? WHERE id = ?', [target, p.id]);
    appendFileSync('data/phash-fix-log.jsonl', JSON.stringify({ action: 'move', photo_id: p.id, from_car: p.car_id, to_car: target, method: 'phash-majority', ts: new Date().toISOString() }) + '\n');
    moved++;
  }
}
console.log('groups', groups.length, 'photos moved', moved, 'skipped', skipped);