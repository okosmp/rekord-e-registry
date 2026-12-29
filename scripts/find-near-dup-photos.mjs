#!/usr/bin/env node
// Поиск похожих (но не одинаковых) фото между карточками по pHash (Хэмминг <= 4).
// Только отчёт. Запуск: node scripts/find-near-dup-photos.mjs
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(join(ROOT, 'data', 'rekord.db'));

function ham(a, b) {
  if (!a || !b || a.length !== b.length) return 99;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  // hex nibble -> bits: count differing bits per nibble via table
  // simpler: treat hex string as binary nibbles
  return n; // placeholder: count differing hex chars, not bits
}

// Better: convert hex phash to bit count difference
function hamBits(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    // popcount of 4-bit
    n += [0,1,1,2,1,2,2,3,1,2,2,3,2,3,3,4][x];
  }
  return n;
}

const rows = db.prepare("SELECT id, car_id, phash, url FROM photos WHERE phash IS NOT NULL AND phash <> '' AND hidden=0 AND disputed=0").all();
// bucket by first 2 hex chars
const buckets = new Map();
for (const r of rows) {
  const key = r.phash.slice(0, 2);
  if (!buckets.has(key)) buckets.set(key, []);
  buckets.set(key, buckets.get(key).concat(r));
}

const pairs = new Map(); // key carA|carB -> {a,b,count,examples}
let found = 0;
for (const [key, items] of buckets) {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.car_id === b.car_id) continue;
      const d = hamBits(a.phash, b.phash);
      if (d > 0 && d <= 6) {
        const k = a.car_id < b.car_id ? a.car_id + '|' + b.car_id : b.car_id + '|' + a.car_id;
        if (!pairs.has(k)) pairs.set(k, { carA: a.car_id, carB: b.car_id, count: 0, minDist: 99, examples: [] });
        const g = pairs.get(k);
        g.count++;
        g.minDist = Math.min(g.minDist, d);
        if (g.examples.length < 3) g.examples.push({ pa: a.id, pb: b.id, dist: d });
        found++;
      }
    }
  }
}

const enriched = [...pairs.values()].map(g => {
  const a = db.prepare('SELECT registry_no, plate FROM cars WHERE id=?').get(g.carA);
  const b = db.prepare('SELECT registry_no, plate FROM cars WHERE id=?').get(g.carB);
  return { ...g, a_no: a?.registry_no, a_plate: a?.plate, b_no: b?.registry_no, b_plate: b?.plate };
}).sort((x, y) => x.minDist - y.minDist || y.count - x.count);

const report = { checkedAt: new Date().toISOString(), candidatePairs: enriched.length, totalNearMatches: found, pairs: enriched.slice(0, 200) };
writeFileSync(join(ROOT, 'data', 'near-dup-photos-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ checkedAt: report.checkedAt, candidatePairs: enriched.length, totalNearMatches: found }, null, 2));
