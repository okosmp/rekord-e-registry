import fs from 'node:fs';
import { all } from '../server/db.mjs';

const dumpPaths = [
  'data/inbox/processed/2026-12-04T23-47-33-184Z__platesmania-cards-all.json',
  'data/inbox/processed/2026-12-04T23-47-33-184Z__platesmania-cards-ru.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-e1sedan-ru.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-e1-2door-ru.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-e1sedan-ru-p0.json',
];
const dump = [];
for (const p of dumpPaths) { try { dump.push(...JSON.parse(fs.readFileSync(p, 'utf8'))); } catch {} }
const byPage = new Map();
for (const r of dump) {
  const page = String(r.page || '').trim();
  if (!page) continue;
  if (!byPage.has(page)) byPage.set(page, r);
}
console.log('dump entries', dump.length, 'unique pages', byPage.size);

const norm = s => String(s || '').toUpperCase().replace(/[^0-9A-ZА-ЯЁІЇЄҐ]/g, '').replace(/[ABEKMHOPCTYX]/g, ch => ({ A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х' }[ch] || ch));

const photos = all(`SELECT p.id,p.url,p.car_id,c.plate card_plate,c.source,c.source_url,c.registry_no
  FROM photos p JOIN cars c ON c.id=p.car_id WHERE c.source='platesmania'`);
let withPage = 0, match = 0, mismatch = 0, noPage = 0, noDump = 0;
const mismatches = [];
for (const p of photos) {
  const m = String(p.source_url || '').match(/(\/[a-z]{2}\/nomer\d+)/);
  if (!m) { noPage++; continue; }
  withPage++;
  const d = byPage.get(m[1]);
  if (!d) { noDump++; continue; }
  const dn = norm(d.plate), cn = norm(p.card_plate);
  if (dn && cn && dn === cn) match++;
  else if (dn && cn) {
    mismatch++;
    if (mismatches.length < 10) mismatches.push({ photo_id: p.id, registry_no: p.registry_no, card_plate: p.card_plate, dump_plate: d.plate, page: m[1], url: p.url, desc: d.desc });
  }
}
console.log({ total: photos.length, withPage, noPage, noDump, match, mismatch });
console.log('samples', JSON.stringify(mismatches.slice(0, 5), null, 2));
NODE