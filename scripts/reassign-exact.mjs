if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
// Точная перепривязка фото по OCR: фото переносится только если OCR прочитал
// номер, который СОВПАДАЕТ с номером ровно одной другой карточки.
// Без «похожих» номеров (lev<=4) — они давали ложные переносы.
// Только UPDATE photos SET car_id. Ничего не удаляет.
import { all, run } from '../server/db.mjs';
import { readFileSync, existsSync, appendFileSync } from 'node:fs';

const LOG = 'data/reassign-log.jsonl';
const H = { A:'А', B:'В', E:'Е', K:'К', M:'М', H:'Н', O:'О', P:'Р', C:'С', T:'Т', Y:'У', X:'Х', I:'І', N:'Н', R:'Р', D:'Д', F:'Ф', G:'Г', J:'Л', L:'Л', Q:'О', S:'С', U:'Ц', V:'В', W:'Ш', Z:'З' };
function canon(s) { return [...(String(s || '')).toUpperCase()].map(ch => H[ch] || ch).join('').replace(/[^0-9А-ЯЁІЇ]/g, ''); }
function lev(a, b) {
  if (a === b) return 0; if (!a.length) return b.length; if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let cur = [i]; for (let j = 1; j <= b.length; j++) { const cost = a[i - 1] === b[j - 1] ? 0 : 1; cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost); } prev = cur; }
  return prev[b.length];
}

// 1. Собираем все отчёты OCR (основной + части фонового скана)
const map = new Map();
for (const f of ['data/pm-all-local-report.jsonl', 'data/scan-a.jsonl', 'data/scan-b.jsonl', 'data/scan-c.jsonl', 'data/scan-d.jsonl']) {
  if (!existsSync(f)) continue;
  for (const ln of readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)) {
    try { const r = JSON.parse(ln); if (r.photo_id != null) map.set(r.photo_id, r); } catch {}
  }
}

const cars = all('SELECT id, registry_no, plate FROM cars');
const byCanon = new Map();
for (const c of cars) { const k = canon(c.plate); if (!k) continue; if (!byCanon.has(k)) byCanon.set(k, []); byCanon.get(k).push(c); }

const photos = new Map(all('SELECT p.id, p.car_id, c.plate AS card_plate, c.registry_no AS card_reg FROM photos p JOIN cars c ON c.id = p.car_id').map(p => [p.id, p]));

// 2. Перенос по точному совпадению номера
const moved = new Set();
const stat = { mismatch: 0, exact: 0, moved: 0, noTarget: 0, ambiguous: 0, short: 0, nearCard: 0 };
for (const [id, x] of map) {
  if (x.status !== 'mismatch') continue;
  const p = photos.get(id);
  if (!p) continue;
  stat.mismatch++;
  const ocr = canon(x.ocr_plate_canon || x.ocr_plate || '');
  const card = canon(p.card_plate);
  if (!ocr || ocr.length < 6) { stat.short++; continue; }
  if (ocr === card) continue;
  if (card && lev(ocr, card) < 3) { stat.nearCard++; continue; }
  const list = byCanon.get(ocr) || [];
  if (!list.length) { stat.noTarget++; continue; }
  if (list.length > 1) { stat.ambiguous++; continue; }
  const t = list[0];
  if (t.id === p.car_id) continue;
  stat.exact++;
  const cur = all('SELECT car_id FROM photos WHERE id = ?', [id])[0];
  if (!cur || cur.car_id !== p.car_id) continue;
  run('UPDATE photos SET car_id = ? WHERE id = ?', [t.id, id]);
  appendFileSync(LOG, JSON.stringify({
    ts: new Date().toISOString(), action: 'reassign_exact_ocr', photo_id: id,
    from_car: p.car_id, from_registry: p.card_reg, to_car: t.id, to_registry: t.registry_no,
    ocr_plate: ocr, method: 'exact-plate', reason: 'OCR plate equals this card plate',
  }) + '\n');
  moved.add(id);
  stat.moved++;
}
console.log(JSON.stringify(stat));
