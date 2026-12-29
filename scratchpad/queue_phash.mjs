import fs from 'node:fs';
import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

function ham(a,b){
  if(!a||!b||a.length!==b.length) return 999;
  let d=0; for(let i=0;i<a.length;i++){ const x=parseInt(a[i],16)^parseInt(b[i],16); d+=[0,1,1,2,1,2,2,3,1,2,2,3,2,3,3,4][x]; } return d;
}
const norm = s => canonicalPlate(s)||'';

const q = JSON.parse(fs.readFileSync('data/review-queue.json','utf8'));
const qIds = new Set(q.map(x=>x.photo_id));
const photos = all("SELECT id, car_id, phash FROM photos WHERE phash IS NOT NULL AND phash <> ''");
const byId = new Map(photos.map(p=>[p.id,p]));
const byCar = new Map();
for(const p of photos){ if(!byCar.has(p.car_id)) byCar.set(p.car_id,[]); byCar.get(p.car_id).push(p); }

const enriched=[];
for(const item of q){
  const p = byId.get(item.photo_id);
  const sameCar = (byCar.get(item.car_id)||[]).filter(x=>x.id!==item.photo_id);
  const sameCarTrusted = sameCar.filter(x=>!qIds.has(x.id));
  const minSame = sameCarTrusted.length ? Math.min(...sameCarTrusted.map(x=>ham(p?.phash,x.phash))) : null;
  const minSameAll = sameCar.length ? Math.min(...sameCar.map(x=>ham(p?.phash,x.phash))) : null;

  let bestCand=null;
  for(const cand of (item.candidates||[])){
    const candPhotos = (byCar.get(cand.id)||[]).filter(x=>!qIds.has(x.id));
    if(!candPhotos.length) continue;
    const d = Math.min(...candPhotos.map(x=>ham(p?.phash,x.phash)));
    if(!bestCand || d<bestCand.dist) bestCand={id:cand.id, registry_no:cand.registry_no, plate:cand.plate, plateDist:cand.dist, phashDist:d, n:candPhotos.length};
  }
  enriched.push({...item, minSameTrusted:minSame, minSameAll, sameCarCount:sameCar.length, sameCarTrustedCount:sameCarTrusted.length, bestCand});
}
fs.writeFileSync('data/pm-queue-phash.json', JSON.stringify(enriched,null,2));
console.log('enriched', enriched.length);
const buckets={};
for(const e of enriched){
  const k = e.status;
  if(!buckets[k]) buckets[k]={n:0, sameClose:0, sameFar:0, candCloser:0, noSame:0};
  const b=buckets[k]; b.n++;
  if(e.minSameTrusted==null) b.noSame++;
  else if(e.minSameTrusted<=10) b.sameClose++;
  else if(e.minSameTrusted>=18) b.sameFar++;
  if(e.bestCand && e.minSameTrusted!=null && e.bestCand.phashDist+4 < e.minSameTrusted) b.candCloser++;
}
console.log(JSON.stringify(buckets,null,2));
