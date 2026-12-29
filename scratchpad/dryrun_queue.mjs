import fs from 'node:fs';
import { all } from '../server/db.mjs';
import { canonicalPlate } from '../server/plate.mjs';

const norm = s => canonicalPlate(s) || '';
const cmp = JSON.parse(fs.readFileSync('data/pm-queue-compare.json','utf8'));
const byPhoto = new Map(cmp.items.map(x=>[x.photo_id, x]));
const phashQ = JSON.parse(fs.readFileSync('data/pm-queue-phash.json','utf8'));

const counts = {};
let moved=0, dismissed=0, kept=0;
const movSamples=[]; const disSamples=[]; const keptSamples=[];
for(const item of phashQ){
  const c = byPhoto.get(item.photo_id) || {};
  const verdict = c.verdict;
  const sameClose = item.minSameTrusted != null && item.minSameTrusted <= 10;
  const sameFar = item.minSameTrusted != null && item.minSameTrusted >= 18;
  const noSame = item.minSameTrusted == null;

  let decision='keep', reason='';
  if (verdict === 'ocr_matches_platesmania_dump' || verdict === 'ocr_close_to_platesmania_dump') { decision='dismiss'; reason='pm_dump_confirms'; }
  else if (sameClose && (verdict === 'ocr_differs_from_dump' || verdict === 'no_dump_ocr_differs' || verdict==='ocr_matches_card')) { decision='dismiss'; reason='phash_same_car'; }
  else if (item.status === 'no-plate-read' && verdict === 'no_ocr_but_have_dump') { decision='dismiss'; reason='no_ocr_pm_single'; }
  else if (item.status === 'no-plate-read' && noSame) { decision='dismiss'; reason='no_ocr_no_refs'; }
  else if ((verdict === 'ocr_differs_from_dump' || verdict === 'no_dump_ocr_differs') && (sameFar || (noSame && verdict==='ocr_differs_from_dump'))) {
    const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
    if (ocrCanon) {
      const targets = all('SELECT id, registry_no, plate FROM cars').filter(car=>car.id!==item.car_id && norm(car.plate)===ocrCanon);
      if (targets.length === 1) { decision='move'; reason='exact_ocr_target'; }
    }
    if (decision!=='move') { decision='keep'; reason='mismatch_no_target'; }
  }
  else if (item.status === 'ocr-found-no-card-plate') {
    const ocrCanon = norm(item.ocr_plate_canon || item.ocr_plate);
    if (ocrCanon) {
      const targets = all('SELECT id, registry_no, plate FROM cars').filter(car=>car.id!==item.car_id && norm(car.plate)===ocrCanon);
      if (targets.length === 1) { decision='move'; reason='no_card_plate_target'; }
    }
    if (decision!=='move') { decision='keep'; reason='no_card_plate_no_target'; }
  }

  counts[decision+'|'+reason] = (counts[decision+'|'+reason]||0)+1;
  if (decision==='dismiss'){ dismissed++; if(disSamples.length<8) disSamples.push({id:item.photo_id, status:item.status, verdict, reason, minSame:item.minSameTrusted}); }
  else if (decision==='move'){ moved++; if(movSamples.length<8) movSamples.push({id:item.photo_id, status:item.status, verdict, reason, ocr:item.ocr_plate}); }
  else { kept++; if(keptSamples.length<8) keptSamples.push({id:item.photo_id, status:item.status, verdict, reason, minSame:item.minSameTrusted}); }
}
console.log('counts:', JSON.stringify(counts,null,2));
console.log('totals:', {dismissed,moved,kept});
console.log('dismiss samples:', JSON.stringify(disSamples,null,2));
console.log('move samples:', JSON.stringify(movSamples,null,2));
console.log('kept samples:', JSON.stringify(keptSamples,null,2));
