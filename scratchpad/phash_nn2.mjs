import { all } from '/workspace/chats/1c58288e6b6a5237754e0972/server/db.mjs';
import { readFileSync } from 'node:fs';
import { canonicalPlate } from '/workspace/chats/1c58288e6b6a5237754e0972/server/plate.mjs';

function hexToBits(hex){const s=String(hex||'').toLowerCase();if(!/^[0-9a-f]{8,16}$/.test(s))return null;const full=s.padStart(16,'0');return{hi:parseInt(full.slice(0,8),16)>>>0,lo:parseInt(full.slice(8),16)>>>0};}
function popcount32(x){let c=0;while(x){x&=x-1;c++;}return c;}
function hamming(a,b){if(!a||!b)return 999;return popcount32(a.hi^b.hi)+popcount32(a.lo^b.lo);}

const q=JSON.parse(readFileSync('data/review-queue.json','utf8'));
const photos=all('SELECT id, car_id, phash FROM photos');
const byCar=new Map();
for(const p of photos){if(!p.phash)continue;const bits=hexToBits(p.phash);if(!bits)continue;if(!byCar.has(p.car_id))byCar.set(p.car_id,[]);byCar.get(p.car_id).push({id:p.id,bits});}
const cars=all('SELECT id,plate,registry_no FROM cars');
const carById=new Map(cars.map(c=>[c.id,c]));

const results=[];
for(const it of q){
  const p=photos.find(x=>x.id===it.photo_id);
  if(!p||!p.phash)continue;
  const bits=hexToBits(p.phash);if(!bits)continue;
  let best=null;
  for(const [carId,arr] of byCar){
    if(carId===it.car_id)continue;
    let min=999;for(const other of arr){const d=hamming(bits,other.bits);if(d<min)min=d;}
    if(min<(best?best.min:999))best={carId,min,n:arr.length};
  }
  if(best && best.min<=12){
    const target=carById.get(best.carId);
    const ocrCanon=canonicalPlate(it.ocr_plate);
    const targetCanon=canonicalPlate(target?.plate);
    const plateMatch = ocrCanon && targetCanon && ocrCanon===targetCanon;
    results.push({photo_id:it.photo_id, from_reg:it.registry_no, ocr:it.ocr_plate, best_min:best.min, best_n:best.n, target_reg:target?.registry_no, target_plate:target?.plate, plateMatch});
  }
}
console.log('total',results.length);
console.log('plateMatch', results.filter(r=>r.plateMatch).length);
for(const r of results.filter(r=>r.plateMatch)) console.log(JSON.stringify(r));
