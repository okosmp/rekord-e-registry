import fs from 'node:fs';
import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const norm = s => canonicalPlate(s) || '';
function lev(a,b){ if(a===b)return 0; if(!a.length)return b.length; if(!b.length)return a.length; let prev=Array.from({length:b.length+1},(_,i)=>i); for(let i=1;i<=a.length;i++){let cur=[i];for(let j=1;j<=b.length;j++){const cost=a[i-1]===b[j-1]?0:1;cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+cost);}prev=cur;}return prev[b.length];}

const cmp = JSON.parse(fs.readFileSync('data/pm-queue-compare.json','utf8'));
const byPhoto = new Map(cmp.items.map(x=>[x.photo_id, x]));
const phashQ = JSON.parse(fs.readFileSync('data/pm-queue-phash.json','utf8'));
const cars = all('SELECT id, plate, registry_no, source_url FROM cars');
const byPlate = new Map();
for(const c of cars){ const cn=norm(c.plate); if(cn){ if(!byPlate.has(cn)) byPlate.set(cn,[]); byPlate.get(cn).push(c);} }

// also map dump page -> car
const carByPage = new Map();
for(const c of cars){ const m=String(c.source_url||'').match(/(\/[a-z]{2}\/nomer\d+)/); if(m) carByPage.set(m[1], c); }

let found=0;
const moves=[];
for(const item of phashQ){
  const c = byPhoto.get(item.photo_id) || {};
  const verdict = c.verdict;
  const sameClose = item.minSameTrusted != null && item.minSameTrusted <= 10;
  const sameFar = item.minSameTrusted != null && item.minSameTrusted >= 18;
  const noSame = item.minSameTrusted == null;
  if (!(verdict === 'ocr_differs_from_dump' && (sameFar || noSame))) continue;
  const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
  if(!ocrCanon) continue;
  // exact
  let targets = (byPlate.get(ocrCanon)||[]).filter(x=>x.id!==item.car_id);
  let how='exact';
  // near
  if(targets.length===0){
    const near = [];
    for(const [cn, arr] of byPlate.entries()){
      const d=lev(ocrCanon, cn);
      if(d===1) for(const x of arr) if(x.id!==item.car_id) near.push({...x,d});
    }
    if(near.length===1){ targets=[near[0]]; how='lev1'; }
  }
  if(targets.length===1){
    found++;
    moves.push({photo_id:item.photo_id, from:item.registry_no, to:targets[0].registry_no, to_id:targets[0].id, ocr:item.ocr_plate, dump:c.dump_plate, how, minSame:item.minSameTrusted});
  }
}
console.log('found moves', found);
console.log(JSON.stringify(moves.slice(0,15),null,2));
fs.writeFileSync('data/pm-queue-moves2.json', JSON.stringify(moves,null,2));
