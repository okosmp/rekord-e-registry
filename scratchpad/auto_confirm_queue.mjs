import fs from 'node:fs';
import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const apply = process.argv.includes('--apply');
const q = JSON.parse(fs.readFileSync('data/review-queue.json','utf8'));
const dumpFiles = fs.readdirSync('data/inbox/processed').filter(f=>/platesmania.*cards/.test(f));
const pagesByDesc = new Map();
for (const f of dumpFiles) {
  const arr = JSON.parse(fs.readFileSync('data/inbox/processed/'+f,'utf8'));
  for (const r of (Array.isArray(arr)?arr:(arr.cards||[]))) {
    if (!r || !r.page) continue;
    const d = String(r.desc||'').trim();
    if (!d) continue;
    if (!pagesByDesc.has(d)) pagesByDesc.set(d, []);
    pagesByDesc.get(d).push(r);
  }
}
const norm = s => canonicalPlate(s) || '';
const key = s => [...norm(s)].sort().join('');
const foldMap = {'0':'О','8':'В','4':'А','6':'Б','3':'З','1':'Т','7':'Т'};
const fold = s => [...norm(s)].map(c=>foldMap[c]||c).join('');
const foldKey = s => [...fold(s)].sort().join('');

const cars = new Map(all('SELECT id, registry_no, plate, source_url FROM cars').map(c=>[c.id,c]));
const photos = new Map(all('SELECT id, car_id, url, caption, phash FROM photos').map(p=>[p.id,p]));
const byCar = new Map();
for (const p of photos.values()) { if(!p.phash) continue; if(!byCar.has(p.car_id)) byCar.set(p.car_id, []); byCar.get(p.car_id).push(p); }
function ham(a,b){ let x=0; for(let i=0;i<a.length;i++) if(a[i]!==b[i]) x++; return x; }

const res = {perm:0, caption:0, phashSameCard:0, foldMatch:0, foldClose:0, other:0};
const dismissed = [];
const left = [];
for (const it of q) {
  const p = photos.get(it.photo_id);
  const car = cars.get(it.car_id);
  if (!p) { left.push(it); res.other++; continue; }
  let reason = null;
  if (it.status === 'match-permutation') reason = 'same_chars_permutation';
  if (!reason && car && p.caption) {
    const desc = String(p.caption).replace(/^PlatesMania\.com\s*·?\s*/,'').trim();
    const hits = pagesByDesc.get(desc) || [];
    if (hits.length) {
      const keys = new Set(hits.map(h=>key(h.plate)));
      if (keys.size === 1 && key(car.plate) && keys.has(key(car.plate))) reason = 'pm_caption_confirms_card';
    }
  }
  if (!reason && p.phash && p.phash.length > 10 && it.status !== 'no-plate-read') {
    const mates = (byCar.get(p.car_id)||[]).filter(x=>x.id!==p.id && x.phash && x.phash.length===p.phash.length);
    const best = mates.reduce((m,x)=>Math.min(m, ham(p.phash, x.phash)), 99);
    if (best <= 8) reason = 'phash_same_card_' + best;
  }
  if (!reason && it.ocr_plate_canon && it.card_plate) {
    if (fold(it.ocr_plate_canon) === fold(it.card_plate) ) reason = 'ocr_confusable_equal';
  }
  if (reason) { dismissed.push({photo_id: it.photo_id, status: it.status, reason, ocr: it.ocr_plate, card_plate: it.card_plate}); }
  else left.push(it);
}
for (const d of dismissed) { if (d.reason.startsWith('same_chars')) res.perm++; else if (d.reason.startsWith('pm_caption')) res.caption++; else if (d.reason.startsWith('phash_same')) res.phashSameCard++; else if (d.reason.startsWith('ocr_confusable')) res.foldMatch++; }
res.other = left.length;
console.log('queue', q.length, 'auto-confirm', dismissed.length, res);
const leftBy = {}; for (const x of left) leftBy[x.status] = (leftBy[x.status]||0)+1;
console.log('left by status', leftBy);
const leftPre = {}; for (const x of left) { const m=String(x.photo_url).match(/^\/images\/([^\/]+)\//); const k=(m?m[1]:'?')+'|'+x.status; leftPre[k]=(leftPre[k]||0)+1; }
console.log('left by prefix', leftPre);
if (apply) {
  const prev = new Set();
  try { for (const id of JSON.parse(fs.readFileSync('data/queue-dismissed-ids.json','utf8'))) prev.add(id); } catch {}
  for (const d of dismissed) prev.add(d.photo_id);
  fs.writeFileSync('data/queue-dismissed-ids.json', JSON.stringify([...prev], null, 0));
  fs.appendFileSync('data/queue-dismissed-reasons.jsonl', dismissed.map(d=>JSON.stringify({ts:new Date().toISOString(), ...d})).join('\n')+'\n');
  // write the remaining queue directly as review-queue.json (build-review-queue also filters dismissed ids when run)
  fs.writeFileSync('data/review-queue.json', JSON.stringify(left, null, 2));
  console.log('applied: dismissed total', prev.size, 'queue now', left.length);
}
