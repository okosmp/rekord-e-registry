if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
// Перенос фото с одинаковым phash к правильной карточке по OCR
import { all, run } from '../server/db.mjs';
import { readFileSync, existsSync, appendFileSync } from 'node:fs';

const LOG = 'data/dup-group-fix-log.jsonl';
const H = { A:'А', B:'В', E:'Е', K:'К', M:'М', H:'Н', O:'О', P:'Р', C:'С', T:'Т', Y:'У', X:'Х' };
function canon(s) { return [...(String(s || '')).toUpperCase()].map(ch => H[ch] || ch).join('').replace(/[^0-9А-ЯЁІЇ]/g, ''); }

// OCR map
const ocr = new Map();
for (const f of ['data/pm-all-local-report.jsonl','data/scan-a.jsonl','data/scan-b.jsonl','data/scan-c.jsonl']) {
  if (!existsSync(f)) continue;
  for (const ln of readFileSync(f,'utf8').trim().split('\n').filter(Boolean)) {
    try { const r = JSON.parse(ln); if (r.photo_id != null) ocr.set(r.photo_id, r); } catch {}
  }
}

const d = JSON.parse(readFileSync('/tmp/dups.json', 'utf8'));

// map car_id -> car
const cars = all('SELECT id, registry_no, plate FROM cars');
const carById = new Map(cars.map(c => [c.id, c]));
const byCanon = new Map();
for (const c of cars) { const k = canon(c.plate); if (!k) continue; if (!byCanon.has(k)) byCanon.set(k, []); byCanon.get(k).push(c); }

let moved = 0;
for (let gi = 0; gi < d.groups.length; gi++) {
  const g = d.groups[gi];
  // collect all photos in group
  const groupPhotos = [];
  for (const c of g.cars) {
    for (const p of (c.photos || [])) {
      groupPhotos.push({ ...p, car: c });
    }
  }
  // find phash-exact clusters
  const clusters = new Map();
  for (const p of groupPhotos) {
    if (!p.phash) continue;
    if (!clusters.has(p.phash)) clusters.set(p.phash, []);
    clusters.get(p.phash).push(p);
  }
  for (const [ph, list] of clusters) {
    if (list.length < 2) continue;
    // determine target car for each photo
    const targets = list.map(p => {
      const r = ocr.get(p.id);
      const car = carById.get(p.car_id) || p.car;
      if (r && r.status === 'match') return { photo: p, carId: p.car_id, reason: 'match' };
      if (r && r.status === 'mismatch' && r.ocr_plate) {
        const ocrCanon = canon(r.ocr_plate);
        const cand = byCanon.get(ocrCanon) || [];
        if (cand.length === 1) return { photo: p, carId: cand[0].id, reason: 'exact-ocr' };
      }
      return { photo: p, carId: p.car_id, reason: 'keep' };
    });
    // choose best target: prefer match, then exact-ocr
    let bestCarId = null;
    for (const t of targets) {
      if (t.reason === 'match') { bestCarId = t.carId; break; }
    }
    if (!bestCarId) {
      for (const t of targets) {
        if (t.reason === 'exact-ocr') { bestCarId = t.carId; break; }
      }
    }
    if (!bestCarId) continue;
    // move all photos in cluster to bestCarId, if not already there
    for (const t of targets) {
      if (t.carId !== bestCarId) {
        const cur = all('SELECT car_id FROM photos WHERE id = ?', [t.photo.id])[0];
        if (cur && cur.car_id !== bestCarId) {
          run('UPDATE photos SET car_id = ? WHERE id = ?', [bestCarId, t.photo.id]);
          appendFileSync(LOG, JSON.stringify({
            ts: new Date().toISOString(), action: 'phash_dup_fix', group: gi+1,
            photo_id: t.photo.id, from_car: t.photo.car.registry_no, to_car: bestCarId,
            reason: t.reason + ' -> best', phash: ph,
          }) + '\n');
          moved++;
        }
      }
    }
  }
}
console.log('moved:', moved);
