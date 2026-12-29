import fs from 'node:fs';
import crypto from 'node:crypto';
import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const q = JSON.parse(fs.readFileSync('data/review-queue.json','utf8'));
const cars = new Map(all('SELECT id, registry_no, plate, source_url FROM cars').map(c=>[c.id,c]));
const photos = all('SELECT id, car_id, url, phash, caption FROM photos');
const qids = new Set(q.map(x=>x.photo_id));

// exact duplicate files (md5) among queue photos
const md5 = f => { try { return crypto.createHash('md5').update(fs.readFileSync('public'+f)).digest('hex'); } catch { return null; } };
const byMd5 = new Map();
for (const p of photos) {
  const m = md5(p.url); if (!m) continue;
  if (!byMd5.has(m)) byMd5.set(m, []);
  byMd5.get(m).push(p.id);
}
function ham(a,b){ if(!a||!b||a.length!==b.length) return 99; let x=0; for(let i=0;i<a.length;i++) if(a[i]!==b[i]) x++; return x; }
const withPh = photos.filter(p=>p.phash && p.phash.length>10);
let exactDup=0, nearOther=[];
const out=[];
for (const it of q) {
  const p = photos.find(x=>x.id===it.photo_id);
  if (!p) { out.push({...it, evidence:'photo-missing'}); continue; }
  const dups = (byMd5.get(md5(p.url))||[]).filter(id=>id!==p.id);
  const dupCars = [...new Set(dups.map(id=>photos.find(x=>x.id===id)?.car_id).filter(c=>c&&c!==p.car_id))];
  // nearest phash in other cars
  let best = [];
  if (p.phash) for (const o of withPh) {
    if (o.car_id===p.car_id) continue;
    const d = ham(p.phash, o.phash);
    if (d <= 12) best.push({car:o.car_id, d, pid:o.id});
  }
  best.sort((a,b)=>a.d-b.d);
  const uniqCars = [...new Set(best.map(b=>b.car))].slice(0,3).map(cid=>({cid, reg:cars.get(cid)?.registry_no, plate:cars.get(cid)?.plate, minD:Math.min(...best.filter(b=>b.car===cid).map(b=>b.d)), n:best.filter(b=>b.car===cid).length}));
  // drive2 blog siblings
  const m = p.url.match(/\/images\/drive2\/(\d+)-/);
  let sib=null;
  if (m) {
    const sibCar = new Map();
    for (const o of photos) if (o.url.includes('/images/drive2/'+m[1]+'-')) sibCar.set(o.car_id,(sibCar.get(o.car_id)||0)+1);
    sib = [...sibCar.entries()].map(([cid,n])=>({cid, reg:cars.get(cid)?.registry_no, plate:cars.get(cid)?.plate, n}));
  }
  out.push({photo_id:it.photo_id, car_id:it.car_id, ocr:it.ocr_plate_canon, card_plate:it.card_plate, status:it.status, verdict:it.compare_verdict, md5DupCars:dupCars.map(c=>({reg:cars.get(c)?.registry_no, plate:cars.get(c)?.plate})), nearOther:uniqCars, sib});
}
fs.writeFileSync('data/q-evidence.json', JSON.stringify(out,null,2));
const n = {md5Other:0, phash8:0, sibOther:0, none:0};
for (const o of out) {
  const hasMd5 = o.md5DupCars?.length>0;
  const hasPh = o.nearOther?.some(c=>c.minD<=8);
  const hasSib = o.sib && new Set(o.sib.map(s=>s.cid)).size>1;
  if(hasMd5) n.md5Other++; if(hasPh) n.phash8++; if(hasSib) n.sibOther++;
}
console.log('total', out.length, n);
const s = out.filter(o=>o.nearOther?.some(c=>c.minD<=8));
console.log('phash<=8 samples', JSON.stringify(s.slice(0,6), null, 1).slice(0,1800));
