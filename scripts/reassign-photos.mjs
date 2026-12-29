if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { all, run } from '../server/db.mjs';
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { canonicalPlate } from '../server/plate.mjs';

const ROOT = process.cwd();
const reportPath = process.argv[2] || 'data/pm-all-local-report.jsonl';
const logPath = 'data/reassign-log.jsonl';

const cars = all('SELECT id, plate FROM cars');
const byCanon = new Map();
for (const c of cars) {
  const canon = canonicalPlate(c.plate);
  if (!canon) continue;
  if (!byCanon.has(canon)) byCanon.set(canon, []);
  byCanon.get(canon).push(c.id);
}

const lines = readFileSync(reportPath, 'utf8').trim().split('\n').filter(Boolean);
let moved = 0, skipped = 0;
for (const ln of lines) {
  let r; try { r = JSON.parse(ln); } catch { continue; }
  if (r.status !== 'mismatch') continue;
  if (!r.ocr_plate_canon || !r.card_plate_canon) continue;
  if (r.lev_dist < 5) continue; // only clear mismatches
  const targets = byCanon.get(r.ocr_plate_canon);
  if (!targets || !targets.length) { skipped++; continue; }
  // don't move if the only matching car is the current one
  const target = targets.find(t => t !== r.car_id);
  if (!target) { skipped++; continue; }
  // verify photo still belongs to original car
  const photo = all('SELECT car_id FROM photos WHERE id = ?', [r.photo_id])[0];
  if (!photo || photo.car_id !== r.car_id) { skipped++; continue; }
  run('UPDATE photos SET car_id = ? WHERE id = ?', [target, r.photo_id]);
  const rec = { photo_id: r.photo_id, from_car: r.car_id, to_car: target, ocr_plate: r.ocr_plate_canon, ts: new Date().toISOString() };
  appendFileSync(logPath, JSON.stringify(rec) + '\n');
  moved++;
}
console.log('moved', moved, 'skipped', skipped);