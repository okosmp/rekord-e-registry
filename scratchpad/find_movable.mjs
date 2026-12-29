import fs from 'node:fs';
import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';
const data = JSON.parse(fs.readFileSync('data/pm-queue-compare.json','utf8'));
const cars = all('SELECT id, plate, registry_no FROM cars');
const norm = s => canonicalPlate(s) || '';
const byPlate = new Map();
for(const c of cars){ const cn=norm(c.plate); if(cn){ if(!byPlate.has(cn)) byPlate.set(cn,[]); byPlate.get(cn).push(c);} }

const diff = data.items.filter(x=>x.verdict==='ocr_differs_from_dump');
let hasTarget=0, noTarget=0, ambiguous=0;
const movable=[];
for(const it of diff){
  const oc = norm(it.ocr_plate);
  if(!oc){ noTarget++; continue; }
  const targets = (byPlate.get(oc)||[]).filter(c=>c.id!==it.car_id);
  if(targets.length===1){ hasTarget++; movable.push({...it, target: targets[0], ocrCanon:oc, dumpCanon:norm(it.dump_plate)}); }
  else if(targets.length>1){ ambiguous++; }
  else { noTarget++; }
}
console.log('diff total', diff.length, 'movable(unique target)', movable.length, 'ambiguous', ambiguous, 'noTarget', noTarget);
console.log('samples movable:', JSON.stringify(movable.slice(0,8).map(m=>({photo_id:m.photo_id, from:m.registry_no, card_plate:m.card_plate, dump_plate:m.dump_plate, ocr:m.ocr_plate, to:m.target.registry_no, toPlate:m.target.plate})),null,2));
fs.writeFileSync('data/pm-queue-movable.json', JSON.stringify(movable,null,2));
