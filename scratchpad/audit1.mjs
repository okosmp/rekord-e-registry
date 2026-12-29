import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const cur = new DatabaseSync('data/rekord.db');
const snap = new DatabaseSync('tmp/zipdb/rekord.db', { readOnly: true });

const stat = (db, sql) => db.prepare(sql).get().n;
console.log('=== COUNTS ===');
console.log('cur cars:', stat(cur, 'SELECT COUNT(*) n FROM cars'));
console.log('snap cars:', stat(snap, 'SELECT COUNT(*) n FROM cars'));
console.log('cur photos:', stat(cur, 'SELECT COUNT(*) n FROM photos'));
console.log('snap photos:', stat(snap, 'SELECT COUNT(*) n FROM photos'));
console.log('cur hidden:', stat(cur, 'SELECT COUNT(*) n FROM photos WHERE COALESCE(hidden,0)=1'));
console.log('cur disputed:', stat(cur, 'SELECT COUNT(*) n FROM photos WHERE COALESCE(disputed,0)=1'));
console.log('cur visible(not hidden/disputed):', stat(cur, "SELECT COUNT(*) n FROM photos WHERE COALESCE(hidden,0)=0 AND COALESCE(disputed,0)=0"));
console.log('cur cars no visible photo:', stat(cur, "SELECT COUNT(*) n FROM cars c WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.car_id=c.id AND COALESCE(p.hidden,0)=0 AND COALESCE(p.disputed,0)=0)"));
console.log('snap disputed:', stat(snap, 'SELECT COUNT(*) n FROM photos WHERE COALESCE(disputed,0)=1'));

const snapRows = snap.prepare('SELECT id, car_id, url FROM photos').all();
const curRows = cur.prepare('SELECT id, car_id, url, hidden, disputed FROM photos').all();
const snapMap = new Map(snapRows.map(r=>[r.id, r]));
const snapIds = new Set(snapRows.map(r=>r.id));
const curIds = new Set(curRows.map(r=>r.id));
let added=0, removed=0, carChanged=0;
for (const r of curRows) {
  if (!snapIds.has(r.id)) added++;
  const s = snapMap.get(r.id);
  if (s && s.car_id !== r.car_id) carChanged++;
}
for (const r of snapRows) if (!curIds.has(r.id)) removed++;
console.log('=== DIFF IDS ===');
console.log('added after 24.12 (ids not in snap):', added);
console.log('removed (in snap not cur):', removed);
console.log('car_id changed vs snap:', carChanged);

const urlMap = new Map();
for (const r of cur.prepare("SELECT id, car_id, url FROM photos WHERE COALESCE(hidden,0)=0 AND COALESCE(disputed,0)=0 AND url LIKE '/images/%'").all()) {
  if (!urlMap.has(r.url)) urlMap.set(r.url, []);
  urlMap.get(r.url).push(r);
}
let crossGroups=0, crossPhotos=0;
for (const [u, arr] of urlMap) {
  const cars = new Set(arr.map(x=>x.car_id));
  if (cars.size > 1) { crossGroups++; crossPhotos += arr.length; }
}
console.log('=== CROSS-CARD VISIBLE DUP URLS ===');
console.log('groups:', crossGroups, 'photos:', crossPhotos);

try {
  const lines = readFileSync('data/reassign-log.jsonl','utf8').trim().split('\n').filter(Boolean);
  console.log('reassign-log entries:', lines.length);
} catch(e){ console.log('reassign-log err', e.message); }
try {
  const lines = readFileSync('data/photo-registry-repair-log.jsonl','utf8').trim().split('\n').filter(Boolean);
  console.log('photo-registry-repair-log entries:', lines.length);
} catch(e){ console.log('repair-log err', e.message); }

cur.close(); snap.close();
