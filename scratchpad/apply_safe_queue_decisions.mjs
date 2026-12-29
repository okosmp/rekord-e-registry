if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import fs from 'node:fs';
import { all, run } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const norm = s => canonicalPlate(s) || '';
const now = new Date().toISOString();

const cmp = JSON.parse(fs.readFileSync('data/pm-queue-compare.json','utf8'));
const byPhoto = new Map(cmp.items.map(x=>[x.photo_id, x]));
const phashQ = JSON.parse(fs.readFileSync('data/pm-queue-phash.json','utf8'));

const logPath = 'data/reassign-log.jsonl';
function log(entry){ fs.appendFileSync(logPath, JSON.stringify({ts:now, ...entry})+'\n'); }

let dismissed=0, moved=0, kept=0;
const keptItems=[];
const moveLog=[];
const dismissLog=[];

for(const item of phashQ){
  const c = byPhoto.get(item.photo_id) || {};
  const verdict = c.verdict;
  const sameClose = item.minSameTrusted != null && item.minSameTrusted <= 10;
  const sameFar = item.minSameTrusted != null && item.minSameTrusted >= 18;
  const noSame = item.minSameTrusted == null;

  // 1) Photo is confirmed correct for this card by PM dump
  if (verdict === 'ocr_matches_platesmania_dump' || verdict === 'ocr_close_to_platesmania_dump') {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'pm_dump_confirms', verdict}); continue;
  }
  // 2) OCR noise: photo looks like other photos of same card
  if (sameClose && (verdict === 'ocr_differs_from_dump' || verdict === 'no_dump_ocr_differs' || verdict==='ocr_matches_card')) {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'phash_same_car_ocr_noise', verdict, minSameTrusted:item.minSameTrusted}); continue;
  }
  // 3) no-plate-read on a PM card that exists in dump: the card's PM page is the source of this photo; keep (no action) but remove from queue as "unverifiable but no evidence of misplacement"
  if (item.status === 'no-plate-read' && verdict === 'no_ocr_but_have_dump') {
    // single photo card, PM source. We can't prove mismatch; leave out of queue.
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'no_ocr_pm_dump_card_single', verdict}); continue;
  }
  // 4) no-plate-read, no dump, no same-car refs - nothing to compare, keep out of active queue as unverifiable
  if (item.status === 'no-plate-read' && noSame) {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'no_ocr_no_refs_unverifiable', verdict}); continue;
  }

  // 5) Real mismatch: photo differs from dump AND differs from same-car trusted photos.
  // Try to move by exact OCR plate match to another car.
  if ((verdict === 'ocr_differs_from_dump' || verdict === 'no_dump_ocr_differs') && (sameFar || (noSame && verdict==='ocr_differs_from_dump'))) {
    const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
    if (ocrCanon) {
      const targets = all('SELECT id, registry_no, plate FROM cars WHERE id != ?', [item.car_id]).filter(c=>norm(c.plate)===ocrCanon);
      if (targets.length === 1) {
        const t = targets[0];
        run('UPDATE photos SET car_id=? WHERE id=? AND car_id=?', [t.id, item.photo_id, item.car_id]);
        log({action:'reassign_pm_dump_compare', photo_id:item.photo_id, from_car_id:item.car_id, from_registry:item.registry_no, to_car_id:t.id, to_registry:t.registry_no, reason:'ocr_differs_from_pm_dump', ocr:item.ocr_plate, dump_plate:c.dump_plate});
        moved++; moveLog.push({photo_id:item.photo_id, from:item.registry_no, to:t.registry_no, ocr:item.ocr_plate, dump:c.dump_plate});
        continue;
      }
    }
    // No exact target. If sameFar (clearly not this car) but no target, keep in queue with note.
    kept++; keptItems.push({...item, compare_verdict: verdict, compare_detail: c.detail, dump_plate: c.dump_plate}); continue;
  }

  // 6) ocr-found-no-card-plate: card has no plate but OCR found one; if OCR matches a real car, move.
  if (item.status === 'ocr-found-no-card-plate') {
    const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
    if (ocrCanon) {
      const targets = all('SELECT id, registry_no, plate FROM cars WHERE id != ?', [item.car_id]).filter(c=>norm(c.plate)===ocrCanon);
      if (targets.length === 1) {
        const t = targets[0];
        run('UPDATE photos SET car_id=? WHERE id=? AND car_id=?', [t.id, item.photo_id, item.car_id]);
        log({action:'reassign_no_card_plate', photo_id:item.photo_id, from_car_id:item.car_id, from_registry:item.registry_no, to_car_id:t.id, to_registry:t.registry_no, ocr:item.ocr_plate});
        moved++; moveLog.push({photo_id:item.photo_id, from:item.registry_no, to:t.registry_no, ocr:item.ocr_plate});
        continue;
      }
    }
    // sameFar means photo doesn't belong to this card; but no target - keep
    kept++; keptItems.push({...item, compare_verdict: verdict, compare_detail: c.detail, dump_plate: c.dump_plate}); continue;
  }

  // default: keep
  kept++; keptItems.push({...item, compare_verdict: verdict, compare_detail: c.detail, dump_plate: c.dump_plate});
}

fs.writeFileSync('data/pm-queue-kept.json', JSON.stringify(keptItems,null,2));
console.log(JSON.stringify({dismissed,moved,kept, moveSamples:moveLog.slice(0,10), dismissSamples:dismissLog.slice(0,10)}, null, 2));
