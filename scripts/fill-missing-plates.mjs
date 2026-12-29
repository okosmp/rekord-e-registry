import { all, run } from '../server/db.mjs';
import { readFileSync, appendFileSync } from 'node:fs';

const report = readFileSync('data/pm-all-local-report.jsonl','utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
// group by car_id, keep first ocr plate per car
const byCar = new Map();
for (const r of report) {
  if (r.status !== 'ocr-found-no-card-plate') continue;
  if (!r.ocr_plate_canon) continue;
  if (!byCar.has(r.car_id)) byCar.set(r.car_id, r.ocr_plate);
}
let filled=0, skipped=0;
for (const [carId, plate] of byCar) {
  const c = all('SELECT plate FROM cars WHERE id=?', [carId])[0];
  if (!c) { skipped++; continue; }
  if (c.plate && String(c.plate).trim()) { skipped++; continue; } // already has plate
  run('UPDATE cars SET plate = ? WHERE id = ?', [plate, carId]);
  appendFileSync('data/plate-fill-log.jsonl', JSON.stringify({ car_id: carId, plate, ts: new Date().toISOString() }) + '\n');
  filled++;
}
console.log('filled', filled, 'skipped', skipped);