import { readFileSync } from 'node:fs';
// reassign-log aggregation
const rl = readFileSync('data/reassign-log.jsonl','utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
console.log('reassign total:', rl.length);
const byMethod = {};
for (const e of rl) { byMethod[e.method||e.action||'unknown'] = (byMethod[e.method||e.action||'unknown']||0)+1; }
console.log('reassign by method/action:', byMethod);
// sample keys
console.log('reassign sample keys:', Object.keys(rl[0]||{}));

// repair-log aggregation
const pl = readFileSync('data/photo-registry-repair-log.jsonl','utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
console.log('repair total:', pl.length);
const byAction = {};
for (const e of pl) { byAction[e.action||'unknown'] = (byAction[e.action||'unknown']||0)+1; }
console.log('repair by action:', byAction);

// cross-card dup urls including hidden/disputed
import { DatabaseSync } from 'node:sqlite';
const cur = new DatabaseSync('data/rekord.db');
const urlMap = new Map();
for (const r of cur.prepare("SELECT id, car_id, url, hidden, disputed FROM photos WHERE url LIKE '/images/%'").all()) {
  if (!urlMap.has(r.url)) urlMap.set(r.url, []);
  urlMap.get(r.url).push(r);
}
let groups=0, photos=0, hiddenInCross=0;
for (const [u, arr] of urlMap) {
  const cars = new Set(arr.map(x=>x.car_id));
  if (cars.size > 1) { groups++; photos += arr.length; hiddenInCross += arr.filter(x=>x.hidden||x.disputed).length; }
}
console.log('ALL cross-card dup url groups:', groups, 'photos:', photos, 'hidden/disputed among them:', hiddenInCross);

// cars with same registry_no? 
const dupRegs = cur.prepare("SELECT registry_no, COUNT(*) c FROM cars GROUP BY registry_no HAVING c>1").all();
console.log('duplicate registry_no groups:', dupRegs.length);
cur.close();
