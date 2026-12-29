if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { all, run, get } from '../server/db.mjs';
import { readFileSync, existsSync, appendFileSync } from 'node:fs';

const H = { A:'А',B:'В',E:'Е',K:'К',M:'М',H:'Н',O:'О',P:'Р',C:'С',T:'Т',Y:'У',X:'Х',I:'І',N:'Н',R:'Р',D:'Д',F:'Ф',G:'Г',J:'Л',L:'Л',Q:'О',S:'С',U:'Ц',V:'В',W:'Ш',Z:'З' };
function canon(s){ return [...String(s||'').toUpperCase()].map(ch=>H[ch]||ch).join('').replace(/[^0-9А-ЯЁІЇ]/g,''); }

// scan rows
const rows=[];
for (const f of ['data/pm-all-local-report.jsonl','data/scan-a.jsonl','data/scan-b.jsonl','data/scan-c.jsonl','data/scan-d.jsonl']) {
  if(!existsSync(f)) continue;
  for (const ln of readFileSync(f,'utf8').trim().split('\n').filter(Boolean)) {
    try { const r=JSON.parse(ln); if(r.photo_id!=null) rows.push(r);} catch{}
  }
}
const scanByPhoto=new Map();
for (const r of rows) scanByPhoto.set(r.photo_id, r);

const groups = all('SELECT phash FROM photos WHERE phash IS NOT NULL AND COALESCE(hidden,0)=0 GROUP BY phash HAVING COUNT(DISTINCT car_id)>1');
let moved=0, hidden=0, cleared=0, skipped=0, ambig=0;
for (const g of groups) {
  const ph = g.phash;
  const photos = all('SELECT id, car_id, url, disputed FROM photos WHERE phash=? AND COALESCE(hidden,0)=0', [ph]);
  // find target car: photo with status 'match'
  const matchPhotos = photos.filter(p => {
    const s = scanByPhoto.get(p.id);
    return s && s.status === 'match';
  });
  const targetCars = new Set(matchPhotos.map(p=>p.car_id));
  if (targetCars.size !== 1) { ambig++; skipped += photos.length; continue; }
  const targetCarId = [...targetCars][0];
  const targetCar = all('SELECT registry_no FROM cars WHERE id=?', [targetCarId])[0];

  for (const p of photos) {
    if (p.car_id === targetCarId && matchPhotos.includes(p)) {
      // keep this one (the match photo)
      continue;
    }
    // move to target car if needed
    if (p.car_id !== targetCarId) {
      const cur = get('SELECT car_id, disputed FROM photos WHERE id=?', [p.id]);
      run('UPDATE photos SET car_id=? WHERE id=?', [targetCarId, p.id]);
      appendFileSync('data/reassign-log.jsonl', JSON.stringify({
        ts: new Date().toISOString(), action: 'reassign_crosscar_phash', photo_id: p.id,
        from_car: cur.car_id, to_car: targetCarId, to_registry: targetCar.registry_no,
        method: 'phash-crosscar', reason: 'identical photo on different cars; OCR match on target',
      }) + '\n');
      moved++;
      if (cur.disputed) {
        run('UPDATE photos SET disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?', [p.id]);
        cleared++;
      }
    }
    // hide as duplicate (phash identical to kept photo on same car)
    run('UPDATE photos SET hidden=1, hidden_reason=? WHERE id=?', ['phash duplicate (cross-car)', p.id]);
    appendFileSync('data/phash-fix-log.jsonl', JSON.stringify({
      ts: new Date().toISOString(), action: 'hide', photo_id: p.id, car_id: targetCarId,
      method: 'phash-crosscar-dup', reason: 'identical to kept photo',
    }) + '\n');
    hidden++;
  }
}
console.log(JSON.stringify({groups: groups.length, moved, hidden, cleared, ambig, skipped}));
