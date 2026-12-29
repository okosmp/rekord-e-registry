if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import fs from 'node:fs';
import { all, run } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const apply = true;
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
const cars = all('SELECT id, registry_no, plate, source_url FROM cars');
const carKey = new Map(); for (const c of cars) { const k = key(c.plate); if (!k) continue; if(!carKey.has(k)) carKey.set(k, []); carKey.get(k).push(c); }
const photos = all("SELECT p.id, p.car_id, p.url, p.caption, c.plate, c.registry_no, c.source_url FROM photos p JOIN cars c ON c.id=p.car_id WHERE p.url LIKE '/images/platesmania/%'");

const rep = new Map();
try { for (const ln of fs.readFileSync('data/pm-all-local-report.jsonl','utf8').trim().split('\n').filter(Boolean)) { const r=JSON.parse(ln); rep.set(r.photo_id, r); } } catch {}
const qIds = new Set(JSON.parse(fs.readFileSync('data/review-queue.json','utf8')).map(x=>x.photo_id));

const stats = {total:0, noDesc:0, descUnknown:0, ambigPlate:0, confirmed:0, moveOne:0, moveByPage:0, noTarget:0, moveAmbig:0, alreadyMoved:0};
const moves = []; const confirmedQ = [];
for (const p of photos) {
  stats.total++;
  const desc = String(p.caption||'').replace(/^PlatesMania\.com\s*·?\s*/,'').trim();
  if (!desc) { stats.noDesc++; continue; }
  const hits = pagesByDesc.get(desc) || [];
  if (!hits.length) { stats.descUnknown++; continue; }
  const keys = new Set(hits.map(h=>key(h.plate)).filter(Boolean));
  if (keys.size !== 1) { stats.ambigPlate++; continue; }
  const K = [...keys][0];
  if (!K) { stats.ambigPlate++; continue; }
  if (key(p.plate) === K) { stats.confirmed++; if (qIds.has(p.id)) confirmedQ.push(p.id); continue; }
  const targets = (carKey.get(K)||[]).filter(c=>c.id !== p.car_id);
  let target = null;
  if (targets.length === 1) { target = targets[0]; stats.moveOne++; }
  else if (targets.length > 1) {
    const pages = new Set(hits.map(h=>h.page));
    const byPage = targets.filter(c=>{ const m = String(c.source_url||'').match(/nomer\d+/); return m && [...pages].some(pg=>pg.endsWith(m[0])); });
    if (byPage.length === 1) { target = byPage[0]; stats.moveByPage++; }
    else { stats.moveAmbig++; }
  } else stats.noTarget++;
  if (target) moves.push({photo_id:p.id, from_id:p.car_id, from_reg:p.registry_no, from_plate:p.plate, to_id:target.id, to_reg:target.registry_no, to_plate:target.plate, desc:desc.slice(0,60), ocr: rep.get(p.id)?.ocr_plate_canon || null, hitPages:[...new Set(hits.map(h=>h.page))].slice(0,3)});
}
console.log(stats, 'confirmedQ', confirmedQ.length, 'moves', moves.length);
const withOcr= moves.filter(m=>m.ocr && key(m.ocr)===key(m.to_plate)).length;
console.log('moves where OCR agrees with target plate:', withOcr, 'of', moves.length);
console.log(JSON.stringify(moves.slice(0,8),null,1).slice(0,2600));
console.log('confirmedQ ids sample', confirmedQ.slice(0,20));
let applied=0;
for (const m of moves) {
  const r = run('UPDATE photos SET car_id = ? WHERE id = ? AND car_id = ?', [m.to_id, m.photo_id, m.from_id]);
  if (r.changes > 0) {
    fs.appendFileSync('data/caption-fix-log.jsonl', JSON.stringify({ts:new Date().toISOString(), action:'caption_resolve_move', photo_id:m.photo_id, from:m.from_reg, to:m.to_reg, desc:m.desc})+'\n');
    applied++;
  }
}
console.log('applied', applied);
fs.writeFileSync('data/pm-caption-moves.json', JSON.stringify(moves,null,2));
fs.writeFileSync('data/pm-caption-confirmed-qids.json', JSON.stringify(confirmedQ));
