import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const report = readFileSync('data/pm-all-local-report.jsonl','utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
let dismissedIds = new Set();
try { dismissedIds = new Set(JSON.parse(readFileSync('data/queue-dismissed-ids.json','utf8'))); } catch {}
let compareByPhoto = new Map();
try {
  const cmp = JSON.parse(readFileSync('data/pm-queue-compare.json','utf8'));
  for (const it of (cmp.items||[])) compareByPhoto.set(it.photo_id, it);
} catch {}
const cars = all('SELECT id, registry_no, plate FROM cars');
const photoCountByCar = new Map();
for (const p of all('SELECT car_id FROM photos')) photoCountByCar.set(p.car_id, (photoCountByCar.get(p.car_id)||0)+1);
const carById = new Map(cars.map(c=>[c.id,c]));
const photoCar = new Map(all('SELECT id, car_id FROM photos').map(p=>[p.id,p.car_id]));
const byCanon = new Map();
for (const c of cars) { const cn = canonicalPlate(c.plate); if (cn && !byCanon.has(cn)) byCanon.set(cn, c.id); }

function lev(a,b){ if(a===b)return 0; if(!a.length)return b.length; if(!b.length)return a.length; let prev=Array.from({length:b.length+1},(_,i)=>i); for(let i=1;i<=a.length;i++){let cur=[i];for(let j=1;j<=b.length;j++){const cost=a[i-1]===b[j-1]?0:1;cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+cost);}prev=cur;}return prev[b.length];}

function nearestCars(ocrCanon, limit=5){
  if(!ocrCanon) return [];
  return cars.map(c=>({id:c.id,registry_no:c.registry_no,plate:c.plate,dist:lev(ocrCanon, canonicalPlate(c.plate)||'')}))
    .filter(x=>x.dist<=6).sort((a,b)=>a.dist-b.dist).slice(0,limit);
}

const queue = [];
for (const r of report) {
  if (r.status === 'match' || r.status === 'likely-ocr-error') continue;
  if (dismissedIds.has(r.photo_id)) continue;
  if (r.status === 'no-plate-read') {
    // Показываем в очереди только машины с одной фотографией — там фото может быть неверным и его нельзя проверить OCR.
    if ((photoCountByCar.get(r.car_id)||0) !== 1) continue;
  }
  // skip already moved photos
  if (photoCar.get(r.photo_id) && photoCar.get(r.photo_id) !== r.car_id) continue;
  // skip no-card-plate items that now have a plate
  if (r.status === 'ocr-found-no-card-plate') {
    const c = carById.get(r.car_id);
    if (c && c.plate && String(c.plate).trim()) continue;
  }
  const cmp = compareByPhoto.get(r.photo_id);
  queue.push({
    photo_id: r.photo_id,
    car_id: r.car_id,
    registry_no: r.registry_no,
    card_plate: r.card_plate,
    ocr_plate: r.ocr_plate,
    ocr_plate_canon: r.ocr_plate_canon,
    status: r.status,
    photo_url: r.photo_url,
    source_url: r.source_url,
    candidates: nearestCars(r.ocr_plate_canon),
    compare_verdict: cmp?.verdict,
    compare_detail: cmp?.detail,
    dump_plate: cmp?.dump_plate,
  });
}
writeFileSync('data/review-queue.json', JSON.stringify(queue, null, 2));
console.log('queue items:', queue.length);
// breakdown
const c={}; queue.forEach(q=>c[q.status]=(c[q.status]||0)+1); console.log(JSON.stringify(c));