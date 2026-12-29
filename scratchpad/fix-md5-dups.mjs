if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
// Разбор одинаковых файлов (md5) на разных карточках.
// Правило: фото должно быть на карточке, чей номер виден на фото (OCR).
// Все копии файла переносятся на эту карточку (UPDATE car_id), файлы не удаляются.
import { all, run } from '../server/db.mjs';
import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const APPLY = process.argv.includes('--apply');
const LOG = 'data/reassign-log.jsonl';
const H = { A:'А', B:'В', E:'Е', K:'К', M:'М', H:'Н', O:'О', P:'Р', C:'С', T:'Т', Y:'У', X:'Х', I:'І', N:'Н', R:'Р', D:'Д', F:'Ф', G:'Г', J:'Л', L:'Л', Q:'О', S:'С', U:'Ц', V:'В', W:'Ш', Z:'З' };
const canon = s => [...String(s || '').toUpperCase()].map(ch => H[ch] || ch).join('').replace(/[^0-9А-ЯЁІЇ]/g, '');
function lev(a, b) { if (a === b) return 0; if (!a.length) return b.length; if (!b.length) return a.length; let prev = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { let cur = [i]; for (let j = 1; j <= b.length; j++) { const cost = a[i - 1] === b[j - 1] ? 0 : 1; cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost); } prev = cur; } return prev[b.length]; }
const sorted = s => [...s].sort().join('');

const map = new Map();
for (const f of ['data/pm-all-local-report.jsonl', 'data/scan-a.jsonl', 'data/scan-b.jsonl', 'data/scan-c.jsonl']) {
  if (!existsSync(f)) continue;
  for (const ln of readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)) { try { const r = JSON.parse(ln); if (r.photo_id != null) map.set(r.photo_id, r); } catch {} }
}
const cars = all('SELECT id, registry_no, plate FROM cars');
const carById = new Map(cars.map(c => [c.id, c]));
const photos = all("SELECT p.id, p.car_id, p.url, c.plate AS card_plate, c.registry_no AS card_reg FROM photos p JOIN cars c ON c.id = p.car_id WHERE p.url LIKE '/images/%'");
const byMd5 = new Map();
for (const p of photos) {
  const fp = 'public' + p.url;
  if (!existsSync(fp)) continue;
  const h = createHash('md5').update(readFileSync(fp)).digest('hex');
  if (!byMd5.has(h)) byMd5.set(h, []);
  byMd5.get(h).push(p);
}

const SUPPORT = new Set(['match', 'match-permutation', 'likely-ocr-error', 'partial-match']);
function targetByOcr(ocrCanon, excludeId) {
  if (!ocrCanon || ocrCanon.length < 5) return null;
  const hits = cars.filter(c => {
    const cc = canon(c.plate); if (!cc || c.id === excludeId) return false;
    if (cc === ocrCanon) return true;
    if (lev(ocrCanon, cc) <= 1) return true;
    if (ocrCanon.length >= 5 && cc.length >= 5 && (cc.includes(ocrCanon) || ocrCanon.includes(cc))) return true;
    if (sorted(cc) === sorted(ocrCanon)) return true;
    return false;
  });
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    // точное совпадение приоритетнее
    const exact = hits.filter(c => canon(c.plate) === ocrCanon);
    if (exact.length === 1) return exact[0];
  }
  return null;
}

let resolved = 0, movedTotal = 0; const unresolved = [];
for (const [h, g] of byMd5) {
  if (new Set(g.map(x => x.car_id)).size < 2) continue;
  // 1. карточка, которую OCR подтверждает для этого фото
  const supported = new Map(); // car_id -> count
  let ocrBest = '';
  for (const p of g) {
    const x = map.get(p.id); if (!x) continue;
    if (x.status === 'match' || x.status === 'match-permutation' || x.status === 'likely-ocr-error' || x.status === 'partial-match') {
      supported.set(p.car_id, (supported.get(p.car_id) || 0) + 1);
    }
    if (x.ocr_plate_canon && (x.status === 'mismatch' || SUPPORT.has(x.status))) {
      if (!ocrBest) ocrBest = canon(x.ocr_plate_canon);
    }
  }
  let target = null; let why = '';
  if (supported.size === 1) {
    const cid = [...supported.keys()][0];
    target = carById.get(cid); why = 'ocr supports this card';
  }
  if (!target && ocrBest && supported.size === 0) {
    const t = targetByOcr(ocrBest, null);
    if (t) { target = t; why = 'ocr plate maps to car ' + canon(t.plate); }
  }
  if (!target) {
    unresolved.push({ md5: h.slice(0, 8), ocr: ocrBest, members: g.map(p => ({ id: p.id, reg: p.card_reg, plate: p.card_plate, status: map.get(p.id)?.status || '-', ocr: map.get(p.id)?.ocr_plate || null })) });
    continue;
  }
  resolved++;
  const moves = g.filter(p => p.car_id !== target.id);
  console.log('GROUP', target.registry_no, target.plate, '<-', moves.map(p => p.id + '@' + p.card_reg + '[' + p.card_plate + ']').join(', '), '|', why);
  if (APPLY) {
    for (const p of moves) {
      const cur = all('SELECT car_id FROM photos WHERE id = ?', [p.id])[0];
      if (!cur || cur.car_id !== p.car_id) continue;
      run('UPDATE photos SET car_id = ? WHERE id = ?', [target.id, p.id]);
      appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), action: 'reassign_md5_dup', photo_id: p.id, from_car: p.car_id, from_registry: p.card_reg, to_car: target.id, to_registry: target.registry_no, ocr_plate: ocrBest || null, method: 'md5-dup', reason: why }) + '\n');
      movedTotal++;
    }
  }
}
console.log(JSON.stringify({ resolved, movedTotal, unresolved: unresolved.length, apply: APPLY }));
if (unresolved.length) {
  for (const u of unresolved) console.log('UNRESOLVED', JSON.stringify(u));
}
