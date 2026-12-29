import { all } from '/workspace/chats/1c58288e6b6a5237754e0972/server/db.mjs';
const photos=all('SELECT id, car_id, phash, url FROM photos');
const byHash=new Map();
for(const p of photos){
  if(!p.phash) continue;
  if(!byHash.has(p.phash)) byHash.set(p.phash,[]);
  byHash.get(p.phash).push(p);
}
let exactDupGroups=0;
let crossCarGroups=0;
let totalExtra=0;
for(const [h,arr] of byHash){
  if(arr.length<2) continue;
  exactDupGroups++;
  const cars=new Set(arr.map(p=>p.car_id));
  if(cars.size>1){ crossCarGroups++; totalExtra+=arr.length-cars.size; }
}
console.log({exactDupGroups, crossCarGroups, totalExtra});
// show a few cross-car exact dups
let shown=0;
for(const [h,arr] of byHash){
  if(arr.length<2) continue;
  const cars=new Set(arr.map(p=>p.car_id));
  if(cars.size>1){
    console.log(JSON.stringify(arr.map(p=>({id:p.id,car:p.car_id,url:p.url}))));
    if(++shown>=10) break;
  }
}
