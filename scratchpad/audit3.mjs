import { DatabaseSync } from 'node:sqlite';
const cur = new DatabaseSync('data/rekord.db');
// plates duplicates
const plateDups = cur.prepare("SELECT plate, COUNT(*) c FROM cars WHERE plate IS NOT NULL AND trim(plate)<>'' GROUP BY plate HAVING c>1 ORDER BY c DESC").all();
console.log('plate duplicate groups:', plateDups.length);
for (const r of plateDups.slice(0,20)) console.log(' ', r.plate, r.c);

// cross-card by phash (visible)
const phashMap = new Map();
for (const r of cur.prepare("SELECT id, car_id, phash FROM photos WHERE COALESCE(hidden,0)=0 AND COALESCE(disputed,0)=0 AND phash IS NOT NULL").all()) {
  if (!phashMap.has(r.phash)) phashMap.set(r.phash, []);
  phashMap.get(r.phash).push(r);
}
let phGroups=0, phPhotos=0;
for (const [h, arr] of phashMap) {
  const cars = new Set(arr.map(x=>x.car_id));
  if (cars.size > 1) { phGroups++; phPhotos += arr.length; }
}
console.log('exact phash cross-card visible groups:', phGroups, 'photos:', phPhotos);

// hidden/disputed cross by phash
const phashMap2 = new Map();
for (const r of cur.prepare("SELECT id, car_id, phash, hidden, disputed FROM photos WHERE phash IS NOT NULL").all()) {
  if (!phashMap2.has(r.phash)) phashMap2.set(r.phash, []);
  phashMap2.get(r.phash).push(r);
}
let ph2=0, ph2photos=0;
for (const [h, arr] of phashMap2) {
  const cars = new Set(arr.map(x=>x.car_id));
  if (cars.size > 1) { ph2++; ph2photos += arr.length; }
}
console.log('exact phash cross-card ALL groups:', ph2, 'photos:', ph2photos);

// drive2 potential merges: same owner+year+engine+city
const rows = cur.prepare("SELECT id, registry_no, owner, year, engine_label, city, source FROM cars WHERE source='drive2' AND owner IS NOT NULL AND owner<>''").all();
console.log('drive2 cars with owner:', rows.length);
// count groups
const gmap = new Map();
for (const r of rows) {
  const key = (r.owner||'')+'|'+r.year+'|'+(r.engine_label||'')+'|'+(r.city||'');
  if (!gmap.has(key)) gmap.set(key, []);
  gmap.get(key).push(r);
}
let multi=0;
for (const [k,v] of gmap) if (v.length>1) multi++;
console.log('drive2 owner+year+engine+city groups with >1 car:', multi);

cur.close();
