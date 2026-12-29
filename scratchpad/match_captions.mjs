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

// build desc -> list of pages
const byDesc = new Map();
for (const r of dump) {
  const desc = String(r.desc || '').trim();
  if (!desc) continue;
  if (!byDesc.has(desc)) byDesc.set(desc, []);
  byDesc.get(desc).push(r);
}
// uniqueness
let unique = 0, multi = 0;
for (const [d, arr] of byDesc) { if (arr.length === 1) unique++; else multi++; }
console.log('desc groups:', byDesc.size, 'unique:', unique, 'multi:', multi);

// For DB platesmania photos, extract desc from caption and match
const photos = all(`SELECT p.id,p.url,p.caption,p.car_id,c.plate card_plate,c.registry_no,c.source_url
  FROM photos p JOIN cars c ON c.id=p.car_id
  WHERE p.url LIKE '/images/platesmania/%' OR p.url LIKE '/images/remote/%'`);
// only those whose car is platesmania
const pmPhotos = photos.filter(p => true);
// Actually filter by car source via join
const rows = all(`SELECT p.id,p.url,p.caption,p.car_id,c.plate card_plate,c.registry_no,c.source,c.source_url
  FROM photos p JOIN cars c ON c.id=p.car_id WHERE c.source='platesmania'`);
let matched = 0, unmatched = 0, multiMatch = 0;
const samples = [];
for (const p of rows) {
  const cap = String(p.caption || '');
  const m = cap.match(/PlatesMania\.com · (.*)/);
  const desc = m ? m[1].trim() : '';
  // desc may include date stuff; try exact then prefix
  let pages = byDesc.get(desc);
  if (!pages) {
    // try removing trailing bits? match by first 40 chars
    for (const [d, arr] of byDesc) {
      if (d.startsWith(desc.slice(0, 40)) || desc.startsWith(d.slice(0, 40))) { pages = arr; break; }
    }
  }
  if (!pages) { unmatched++; continue; }
  matched++;
  if (pages.length > 1) multiMatch++;
  if (samples.length < 5) samples.push({ id: p.id, desc: desc.slice(0, 60), pages: pages.map(x => x.page + ' ' + x.plate) });
}
console.log({ total: rows.length, matched, unmatched, multiMatch });
console.log(JSON.stringify(samples, null, 2));
NODE