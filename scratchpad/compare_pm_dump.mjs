import fs from 'node:fs';
import { all, get, run } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const dumpPaths = [
  'data/inbox/processed/2026-12-04T23-47-33-184Z__platesmania-cards-all.json',
  'data/inbox/processed/2026-12-04T23-47-33-184Z__platesmania-cards-ru.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-e1sedan-ru.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-e1-2door-ru.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-e1sedan-ru-p0.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-am.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-az.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-ge.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-kg.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-md.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-tj.json',
  'data/inbox/processed/2026-12-06T09-03-22-133Z__platesmania-uz.json',
];
const dump = [];
for (const p of dumpPaths) { try { dump.push(...JSON.parse(fs.readFileSync(p, 'utf8'))); } catch {} }
const byPage = new Map();
for (const r of dump) {
  const page = String(r.page || '').trim();
  if (!page) continue;
  if (!byPage.has(page)) byPage.set(page, r);
}
console.log('dump unique pages', byPage.size);

function norm(s) { return canonicalPlate(s) || String(s || '').toUpperCase().replace(/[^0-9A-ZА-ЯЁІЇЄҐ]/g, ''); }
function lev(a, b) {
  if (a === b) return 0; if (!a.length) return b.length; if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let cur = [i]; for (let j = 1; j <= b.length; j++) { const cost = a[i - 1] === b[j - 1] ? 0 : 1; cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost); } prev = cur; }
  return prev[b.length];
}

const q = JSON.parse(fs.readFileSync('data/review-queue.json', 'utf8'));
const cars = all('SELECT id, plate, registry_no, source, source_url FROM cars');
const carById = new Map(cars.map(c => [c.id, c]));
const byPlateCanon = new Map();
for (const c of cars) { const cn = norm(c.plate); if (cn) { if (!byPlateCanon.has(cn)) byPlateCanon.set(cn, []); byPlateCanon.get(cn).push(c); } }

const out = [];
const stats = {};
for (const item of q) {
  const car = carById.get(item.car_id);
  const pageMatch = String(car?.source_url || '').match(/(\/[a-z]{2}\/nomer\d+)/);
  const dumpRow = pageMatch ? byPage.get(pageMatch[1]) : null;
  const dumpPlate = dumpRow ? String(dumpRow.plate || '') : null;
  const dumpCanon = norm(dumpPlate);
  const cardCanon = norm(item.card_plate);
  const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);

  let verdict = 'unknown';
  let detail = '';

  if (dumpCanon) {
    if (ocrCanon && ocrCanon === dumpCanon) {
      verdict = 'ocr_matches_platesmania_dump'; // photo shows same plate as PM page -> photo is correct for this card
      detail = 'OCR совпал с номером на PlatesMania';
    } else if (ocrCanon && lev(ocrCanon, dumpCanon) <= 1) {
      verdict = 'ocr_close_to_platesmania_dump';
      detail = 'OCR почти совпал с номером на PlatesMania';
    } else if (!ocrCanon) {
      verdict = 'no_ocr_but_have_dump';
      detail = 'OCR не прочитал номер, но у карточки есть номер PlatesMania';
    } else {
      // OCR differs from dump. Could be wrong photo OR wrong OCR.
      // Check if OCR matches some other car.
      const other = byPlateCanon.get(ocrCanon);
      verdict = 'ocr_differs_from_dump';
      detail = other ? `OCR указывает на другую карточку (${other[0].registry_no})` : 'OCR не совпал с PlatesMania и не нашёл карточку';
    }
  } else {
    // no dump for this car (not a pm card or page not in dump)
    if (ocrCanon && cardCanon && ocrCanon === cardCanon) verdict = 'ocr_matches_card';
    else if (!ocrCanon) verdict = 'no_ocr_no_dump';
    else verdict = 'no_dump_ocr_differs';
  }

  stats[verdict] = (stats[verdict] || 0) + 1;
  out.push({
    photo_id: item.photo_id,
    car_id: item.car_id,
    registry_no: item.registry_no,
    status: item.status,
    photo_url: item.photo_url,
    card_plate: item.card_plate,
    dump_plate: dumpPlate,
    dump_page: pageMatch ? pageMatch[1] : null,
    ocr_plate: item.ocr_plate,
    verdict,
    detail,
    candidates: (item.candidates || []).slice(0, 3),
  });
}

fs.writeFileSync('data/pm-queue-compare.json', JSON.stringify({ stats, items: out }, null, 2));
console.log(JSON.stringify(stats, null, 2));
console.log('written data/pm-queue-compare.json');
NODE