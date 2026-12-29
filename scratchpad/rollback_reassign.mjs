// Откат переносов фото из data/reassign-log.jsonl (в обратном порядке).
// Только UPDATE photos SET car_id = from_car. Ничего не удаляет.
import { all, run } from '../server/db.mjs';
import { readFileSync, appendFileSync } from 'node:fs';

const logPath = 'data/reassign-log.jsonl';
const rbLog = 'data/rollback-log.jsonl';
const entries = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

function fromOf(e) { return e.from_car || e.from_car_id || null; }
function toOf(e) { return e.to_car || e.to_car_id || null; }

let rolled = 0, skipped = 0, already = 0;
for (let i = entries.length - 1; i >= 0; i--) {
  const e = entries[i];
  const from = fromOf(e), to = toOf(e);
  if (!e.photo_id || !from || !to) { skipped++; continue; }
  const cur = all('SELECT car_id FROM photos WHERE id = ?', [e.photo_id])[0];
  if (!cur) { skipped++; continue; }
  if (cur.car_id === from) { already++; continue; }
  if (cur.car_id !== to) { skipped++; continue; }
  run('UPDATE photos SET car_id = ? WHERE id = ?', [from, e.photo_id]);
  appendFileSync(rbLog, JSON.stringify({
    ts: new Date().toISOString(), photo_id: e.photo_id,
    from_car: to, to_car: from, method: e.method || e.action || 'legacy',
    ocr_plate: e.ocr_plate || null, orig_ts: e.ts || null,
  }) + '\n');
  rolled++;
}
console.log(JSON.stringify({ entries: entries.length, rolled, already, skipped }));
