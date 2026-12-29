import { all } from '../server/db.mjs';
import { readFileSync, existsSync } from 'node:fs';
import crypto from 'node:crypto';

const d = JSON.parse(readFileSync('/tmp/dups.json', 'utf8'));

const ocr = new Map();
for (const f of ['data/pm-all-local-report.jsonl','data/scan-a.jsonl','data/scan-b.jsonl','data/scan-c.jsonl']) {
  if (!existsSync(f)) continue;
  for (const ln of readFileSync(f,'utf8').trim().split('\n').filter(Boolean)) {
    try { const r = JSON.parse(ln); if (r.photo_id != null) ocr.set(r.photo_id, r); } catch {}
  }
}

function md5File(url) {
  const p = url.startsWith('/') ? '../public' + url : url;
  try { const b = readFileSync(p); return crypto.createHash('md5').update(b).digest('hex'); } catch { return null; }
}

const H = { A:'А', B:'В', E:'Е', K:'К', M:'М', H:'Н', O:'О', P:'Р', C:'С', T:'Т', Y:'У', X:'Х' };
function canon(s) { return [...(String(s || '')).toUpperCase()].map(ch => H[ch] || ch).join('').replace(/[^0-9А-ЯЁІЇ]/g, ''); }

for (let gi = 0; gi < d.groups.length; gi++) {
  const g = d.groups[gi];
  console.log('\n=== GROUP ' + (gi+1) + ' [' + g.reason + '] score=' + g.score + ' ===');
  const allPhotos = [];
  for (const c of g.cars) {
    const dupPhotos = c.photos || [];
    const plateCanon = canon(c.plate);
    console.log('  ' + c.registry_no + ' ' + c.plate + ' (canon=' + plateCanon + ', photos=' + dupPhotos.length + ')');
    for (const p of dupPhotos) {
      const r = ocr.get(p.id);
      const md5 = md5File(p.url);
      const ocrStr = r ? (r.status + ' ' + (r.ocr_plate||'')) : 'not-scanned';
      console.log('    photo ' + p.id + ': md5=' + (md5||'n/a') + ' phash=' + (p.phash||'null') + ' ocr=' + ocrStr);
      allPhotos.push({ id: p.id, car: c.registry_no, plate: c.plate, plateCanon, md5, phash: p.phash, ocr: r });
    }
  }
  // md5 duplicates
  const md5map = new Map();
  for (const p of allPhotos) { if (p.md5) { if (!md5map.has(p.md5)) md5map.set(p.md5, []); md5map.get(p.md5).push(p); } }
  const md5dups = [...md5map.values()].filter(v => v.length > 1);
  if (md5dups.length) console.log('  MD5-DUPS: ' + md5dups.map(v => v.map(p=>p.id).join(',')).join(' | '));
  // phash duplicates (exact same string)
  const phashmap = new Map();
  for (const p of allPhotos) { if (p.phash) { if (!phashmap.has(p.phash)) phashmap.set(p.phash, []); phashmap.get(p.phash).push(p); } }
  const phashdups = [...phashmap.values()].filter(v => v.length > 1);
  if (phashdups.length) console.log('  PHASH-EXACT: ' + phashdups.map(v => v.map(p=>p.id).join(',')).join(' | '));
  // cross-mismatch: photo ocr matches another car in group
  const cross = [];
  for (const p of allPhotos) {
    if (p.ocr && p.ocr.status === 'mismatch' && p.ocr.ocr_plate) {
      const ocrCanon = canon(p.ocr.ocr_plate);
      const targetCar = allPhotos.find(x => x.plateCanon === ocrCanon && x.car !== p.car);
      if (targetCar) cross.push(p.id + ' (ocr=' + ocrCanon + ' -> ' + targetCar.car + ')');
    }
  }
  if (cross.length) console.log('  CROSS-MISMATCH: ' + cross.join('; '));
}
