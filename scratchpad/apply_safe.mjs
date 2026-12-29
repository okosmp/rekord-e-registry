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

  if (verdict === 'ocr_matches_platesmania_dump' || verdict === 'ocr_close_to_platesmania_dump') {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'pm_dump_confirms', verdict}); continue;
  }
  if (sameClose && (verdict === 'ocr_differs_from_dump' || verdict === 'no_dump_ocr_differs' || verdict==='ocr_matches_card')) {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'phash_same_car_ocr_noise', verdict, minSameTrusted:item.minSameTrusted}); continue;
  }
  if (item.status === 'no-plate-read' && verdict === 'no_ocr_but_have_dump') {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'no_ocr_pm_dump_card_single', verdict}); continue;
  }
  if (item.status === 'no-plate-read' && noSame) {
    dismissed++; dismissLog.push({photo_id:item.photo_id, reason:'no_ocr_no_refs_unverifiable', verdict}); continue;
  }

  if ((verdict === 'ocr_differs_from_dump' || verdict === 'no_dump_ocr_differs') && (sameFar || (noSame && verdict==='ocr_differs_from_dump'))) {
    const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
    if (ocrCanon) {
      const targets = all('SELECT id, registry_no, plate FROM cars WHERE id != ?', [item.car_id]).filter(t=>norm(t.plate)===ocrCanon);
      if (targets.length === 1) {
        const t = targets[0];
        const r = run('UPDATE photos SET car_id=? WHERE id=? AND car_id=?', [t.id, item.photo_id, item.car_id]);
        if (r.changes > 0) {
          log({action:'reassign_pm_dump_compare', photo_id:item.photo_id, from_car_id:item.car_id, from_registry:item.registry_no, to_car_id:t.id, to_registry:t.registry_no, reason:'ocr_differs_from_pm_dump', ocr:item.ocr_plate, dump_plate:c.dump_plate});
          moved++; moveLog.push({photo_id:item.photo_id, from:item.registry_no, to:t.registry_no, ocr:item.ocr_plate, dump:c.dump_plate});
          continue;
        }
      }
    }
    kept++; keptItems.push({...item, compare_verdict: verdict, compare_detail: c.detail, dump_plate: c.dump_plate}); continue;
  }

  if (item.status === 'ocr-found-no-card-plate') {
    const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
    if (ocrCanon) {
      const targets = all('SELECT id, registry_no, plate FROM cars WHERE id != ?', [item.car_id]).filter(t=>norm(t.plate)===ocrCanon);
      if (targets.length === 1) {
        const t = targets[0];
        const r = run('UPDATE photos SET car_id=? WHERE id=? AND car_id=?', [t.id, item.photo_id, item.car_id]);
        if (r.changes > 0) {
          log({action:'reassign_no_card_plate', photo_id:item.photo_id, from_car_id:item.car_id, from_registry:item.registry_no, to_car_id:t.id, to_registry:t.registry_no, ocr:item.ocr_plate});
          moved++; moveLog.push({photo_id:item.photo_id, from:item.registry_no, to:t.registry_no, ocr:item.ocr_plate});
          continue;
        }
      }
    }
    kept++; keptItems.push({...item, compare_verdict: verdict, compare_detail: c.detail, dump_plate: c.dump_plate}); continue;
  }

  kept++; keptItems.push({...item, compare_verdict: verdict, compare_detail: c.detail, dump_plate: c.dump_plate});
}

fs.writeFileSync('data/pm-queue-kept.json', JSON.stringify(keptItems,null,2));
console.log(JSON.stringify({dismissed,moved,kept, moveSamples:moveLog.slice(0,10), dismissSamples:dismissLog.slice(0,10)}, null, 2));
