if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { all, run } from '../server/db.mjs';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalPlate, findPlatesAny } from '../server/plate.mjs';

const ROOT = process.cwd();

// 1. collect phash groups with different cars
const rows = all("SELECT id,car_id,phash,url FROM photos WHERE phash IS NOT NULL AND phash != ''");
const by = new Map();
for (const r of rows) { if (!by.has(r.phash)) by.set(r.phash, []); by.get(r.phash).push(r); }
const groups = [...by.values()].filter(a => new Set(a.map(x => x.car_id)).size > 1);

// 2. collect unique photo paths
const photoPaths = [];
const pathToPhoto = new Map();
for (const g of groups) {
  for (const p of g) {
    const local = p.url.startsWith('/images/') ? join(ROOT, 'public', p.url) : null;
    if (local) { photoPaths.push(local); pathToPhoto.set(local, p); }
  }
}
const uniqPaths = [...new Set(photoPaths)];
writeFileSync('/tmp/phash-paths.json', JSON.stringify(uniqPaths));

// 3. run OCR
const res = spawnSync('python3', ['scripts/plate-paddleocr.py', '/tmp/phash-paths.json'], { encoding: 'utf8', timeout: 300000 });
let ocr = {};
try { ocr = JSON.parse(res.stdout || '{}'); } catch (e) { console.error('ocr parse fail', e.message); }

// 4. build ocr canon per photo
const ocrCanonByPhotoId = new Map();
for (const [path, texts] of Object.entries(ocr)) {
  const p = pathToPhoto.get(path);
  if (!p) continue;
  const cands = findPlatesAny((texts || []).join('\n'));
  const canon = cands.length ? canonicalPlate(cands[0].canon) : '';
  ocrCanonByPhotoId.set(p.id, canon);
}

// 5. process groups
let moved = 0, deleted = 0, skipped = 0;
const log = [];
for (const g of groups) {
  // determine target car by OCR canon (first photo with a hit)
  const carIds = [...new Set(g.map(p => p.car_id))];
  const carPlates = new Map();
  for (const cid of carIds) {
    const c = all('SELECT plate FROM cars WHERE id=?', [cid])[0];
    carPlates.set(cid, c ? canonicalPlate(c.plate) : '');
  }
  // try to find a car whose plate matches any photo's ocr canon
  let targetCar = null;
  for (const p of g) {
    const canon = ocrCanonByPhotoId.get(p.id);
    if (!canon) continue;
    for (const cid of carIds) {
      if (carPlates.get(cid) === canon) { targetCar = cid; break; }
    }
    if (targetCar) break;
  }
  if (!targetCar) { skipped++; continue; }
  // reassign all photos in group to targetCar, delete duplicates from other cars
  for (const p of g) {
    if (p.car_id === targetCar) continue;
    // verify photo still in original car
    const cur = all('SELECT car_id FROM photos WHERE id=?', [p.id])[0];
    if (!cur || cur.car_id !== p.car_id) continue;
    // delete duplicate (same photo in wrong car)
    run('DELETE FROM photos WHERE id=?', [p.id]);
    deleted++;
    log.push({ action: 'delete', photo_id: p.id, car_id: p.car_id, target_car: targetCar, ts: new Date().toISOString() });
  }
  moved++;
}
const { appendFileSync } = await import('node:fs');
for (const e of log) appendFileSync('data/phash-fix-log.jsonl', JSON.stringify(e) + '\n');
console.log('groups processed:', moved, 'photos deleted:', deleted, 'skipped:', skipped);