if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { all, run, get } from '../server/db.mjs';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';

const H = { A:'А',B:'В',E:'Е',K:'К',M:'М',H:'Н',O:'О',P:'Р',C:'С',T:'Т',Y:'У',X:'Х',I:'І',N:'Н',R:'Р',D:'Д',F:'Ф',G:'Г',J:'Л',L:'Л',Q:'О',S:'С',U:'Ц',V:'В',W:'Ш',Z:'З' };
function canon(s){ return [...String(s||'').toUpperCase()].map(ch=>H[ch]||ch).join('').replace(/[^0-9А-ЯЁІЇ]/g,''); }

const cars = all('SELECT id, registry_no, plate FROM cars');
const byCanon = new Map();
for (const c of cars){ const k=canon(c.plate); if(!k) continue; if(!byCanon.has(k)) byCanon.set(k,[]); byCanon.get(k).push(c); }

// collect scan rows
const rows=[];
for (const f of ['data/pm-all-local-report.jsonl','data/scan-a.jsonl','data/scan-b.jsonl','data/scan-c.jsonl','data/scan-d.jsonl']) {
  if(!existsSync(f)) continue;
  for (const ln of readFileSync(f,'utf8').trim().split('\n').filter(Boolean)) {
    try { const r=JSON.parse(ln); if(r.photo_id!=null) rows.push(r);} catch{}
  }
}
// unique by photo_id (keep last)
const byPhoto=new Map();
for (const r of rows) byPhoto.set(r.photo_id, r);

let moved=0, skipped=0, cleared=0, noTarget=0, ambig=0;
const actions=[];
for (const [pid, r] of byPhoto) {
  const cur = get('SELECT car_id, disputed FROM photos WHERE id=?', [pid]);
  if (!cur) { skipped++; continue; }
  if (cur.car_id === null) { skipped++; continue; }
  // hidden?
  const h = get('SELECT hidden FROM photos WHERE id=?', [pid]);
  if (h && h.hidden) { skipped++; continue; }

  // collect candidates
  const cands = new Set();
  if (r.ocr_plate_canon) cands.add(canon(r.ocr_plate_canon));
  if (r.ocr_plate) cands.add(canon(r.ocr_plate));
  for (const c of (r.ocr_candidates||[])) cands.add(canon(c));
  cands.delete('');

  // find target cars (different from current)
  const targetSet = new Set();
  for (const k of cands) {
    const list = byCanon.get(k);
    if (!list) continue;
    for (const c of list) {
      if (c.id !== cur.car_id) targetSet.add(c.id);
    }
  }
  if (targetSet.size === 0) { noTarget++; continue; }
  if (targetSet.size > 1) { ambig++; continue; }
  const targetId = [...targetSet][0];
  const targetCar = cars.find(c=>c.id===targetId);

  // move
  run('UPDATE photos SET car_id=? WHERE id=?', [targetId, pid]);
  appendFileSync('data/reassign-log.jsonl', JSON.stringify({
    ts: new Date().toISOString(), action: 'reassign_candidate_exact', photo_id: pid,
    from_car: cur.car_id, to_car: targetId, to_registry: targetCar.registry_no,
    method: 'ocr-candidate-exact', reason: 'an OCR candidate equals this card plate',
  }) + '\n');
  moved++;
  // clear disputed if set
  if (cur.disputed) {
    run('UPDATE photos SET disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?', [pid]);
    cleared++;
    // add keep label
    const row = all('SELECT p.id,p.car_id,c.registry_no,p.url,p.phash FROM photos p LEFT JOIN cars c ON c.id=p.car_id WHERE p.id=?', [pid])[0];
    if (row) {
      run('INSERT INTO photo_labels (photo_id, car_id, registry_no, url, phash, label, source, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [row.id, row.car_id, row.registry_no, row.url, row.phash, 'keep', 'auto-candidate', 'OCR candidate exact match', new Date().toISOString()]);
    }
  }
}
console.log(JSON.stringify({moved, cleared, noTarget, ambig, skipped}));
