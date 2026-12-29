if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { all, run } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';
import { readFileSync, appendFileSync } from 'node:fs';

const reportPath = process.argv[2] || 'data/pm-all-local-report.jsonl';
const logPath = 'data/reassign-log.jsonl';
const rows = readFileSync(reportPath, 'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
const cars = all('SELECT id, plate FROM cars');
function lev(a,b){ if(a===b)return 0; if(!a.length)return b.length; if(!b.length)return a.length; let prev=Array.from({length:b.length+1},(_,i)=>i); for(let i=1;i<=a.length;i++){let cur=[i];for(let j=1;j<=b.length;j++){const cost=a[i-1]===b[j-1]?0:1;cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+cost);}prev=cur;}return prev[b.length];}

let moved=0, skipped=0;
for (const r of rows) {
  if (r.status !== 'mismatch') continue;
  if (!r.ocr_plate_canon || !r.card_plate_canon) continue;
  if (r.lev_dist < 4) continue; // current card clearly wrong
  // find nearest other car
  let best=null;
  for (const c of cars) {
    const cn = canonicalPlate(c.plate);
    if (!cn || c.id === r.car_id) continue;
    const d = lev(r.ocr_plate_canon, cn);
    if (d <= 1 && (!best || d < best.d)) best = { id: c.id, d };
  }
  if (!best) { skipped++; continue; }
  const photo = all('SELECT car_id FROM photos WHERE id = ?', [r.photo_id])[0];
  if (!photo || photo.car_id !== r.car_id) { skipped++; continue; }
  run('UPDATE photos SET car_id = ? WHERE id = ?', [best.id, r.photo_id]);
  appendFileSync(logPath, JSON.stringify({ photo_id: r.photo_id, from_car: r.car_id, to_car: best.id, ocr_plate: r.ocr_plate_canon, method: 'near-lev1', ts: new Date().toISOString() }) + '\n');
  moved++;
}
console.log('moved', moved, 'skipped', skipped);