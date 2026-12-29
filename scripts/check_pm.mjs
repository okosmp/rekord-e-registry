import { all } from '../server/db.mjs';
import { canonicalPlate, findPlatesAny } from '../server/plate.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const limit = Number((args.find(a=>a.startsWith('--limit='))||'').split('=')[1]||0) || 0;
const offset = Number((args.find(a=>a.startsWith('--offset='))||'').split('=')[1]||0) || 0;
const batchSize = Number((args.find(a=>a.startsWith('--batch='))||'').split('=')[1]||30) || 30;
const outPath = args.find(a=>a.startsWith('--out='))?.split('=')[1] || join(ROOT, 'data', 'pm-mismatch-report.jsonl');
const skipFile = args.find(a=>a.startsWith('--skip-file='))?.split('=').slice(1).join('=') || '';

const rows = all(`
  SELECT c.id as car_id, c.registry_no, c.plate, c.source_url, c.series,
         p.id as photo_id, p.url
  FROM photos p
  JOIN cars c ON c.id = p.car_id
  ORDER BY p.id
`);

function toLocal(url) {
  if (!url) return null;
  if (url.startsWith('/images/')) return join(ROOT, 'public', url);
  return null;
}

let items = rows.map(r => ({...r, local: toLocal(r.url)})).filter(r => r.local && existsSync(r.local));
// skip already-checked photo_ids (resume support)
const checkedIds = new Set();
if (skipFile) {
  try {
    const lines = readFileSync(skipFile, 'utf8').trim().split('\n').filter(Boolean);
    for (const ln of lines) { try { checkedIds.add(JSON.parse(ln).photo_id); } catch {} }
  } catch {}
}
if (checkedIds.size) items = items.filter(r => !checkedIds.has(r.photo_id));
if (offset) items = items.slice(offset);
if (limit) items = items.slice(0, limit);

console.error(`items=${items.length} (offset=${offset} limit=${limit} skip=${checkedIds.size})`);

function paddleBatch(paths) {
  const input = `/tmp/paddle-batch-${process.pid}-${Date.now()}.json`;
  writeFileSync(input, JSON.stringify(paths));
  const res = spawnSync('python3', [join(ROOT, 'scripts/plate-paddleocr.py'), input], {
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, OMP_NUM_THREADS: '2', PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' },
  });
  try { return JSON.parse(res.stdout || '{}'); } catch {
    console.error('paddle parse fail', (res.stderr||'').slice(0,300));
    return {};
  }
}

function normPlate(s) {
  const c = canonicalPlate(s);
  return c || '';
}

function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

function sortedEqual(a, b) {
  return a && b && a.length === b.length && [...a].sort().join('') === [...b].sort().join('');
}

function substringOverlap(a, b) {
  // returns max length of common substring
  if (!a || !b) return 0;
  let best = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i+k] === b[j+k]) k++;
      if (k > best) best = k;
    }
  }
  return best;
}

function allPlatesFromTexts(texts) {
  const out = [];
  const seen = new Set();
  const joined = (texts||[]).join('\n');
  for (const h of findPlatesAny(joined)) {
    if (!seen.has(h.canon)) { seen.add(h.canon); out.push(h); }
  }
  for (const t of (texts||[])) {
    for (const h of findPlatesAny(t)) {
      if (!seen.has(h.canon)) { seen.add(h.canon); out.push(h); }
    }
  }
  // sort by count desc
  out.sort((a,b)=> (b.count||0)-(a.count||0));
  return out;
}

let mismatches = 0, checked = 0, noRead = 0, same = 0;

for (let i=0; i<items.length; i+=batchSize) {
  const chunk = items.slice(i, i+batchSize);
  const paths = chunk.map(x=>x.local);
  const po = paddleBatch(paths);
  for (const item of chunk) {
    checked++;
    const texts = po[item.local] || [];
    const cands = allPlatesFromTexts(texts);
    const hit = cands.length ? cands[0] : null;
    const ocrCanon = hit ? hit.canon : '';
    const ocrDisplay = hit ? hit.display : (texts[0] || '').trim();
    const cardCanon = normPlate(item.plate);
    const hasCard = cardCanon && cands.some(c => c.canon === cardCanon);
    const levDist = (cardCanon && ocrCanon) ? lev(cardCanon, ocrCanon) : 99;
    const permMatch = sortedEqual(cardCanon, ocrCanon);
    const subOverlap = substringOverlap(cardCanon, ocrCanon);
    let status = 'no-plate-read';
    if (cands.length) {
      if (hasCard) status = 'match';
      else if (permMatch) status = 'match-permutation';
      else if (levDist <= 2) status = 'likely-ocr-error';
      else if (subOverlap >= 5 && subOverlap >= Math.min(cardCanon.length, ocrCanon.length) * 0.6) status = 'partial-match';
      else if (!cardCanon) status = 'ocr-found-no-card-plate';
      else status = 'mismatch';
    }
    if (status === 'mismatch') mismatches++;
    if (status === 'match') same++;
    if (status === 'no-plate-read') noRead++;
    const rec = {
      status,
      car_id: item.car_id,
      registry_no: item.registry_no,
      card_plate: item.plate,
      card_plate_canon: cardCanon,
      ocr_plate: ocrDisplay || null,
      ocr_plate_canon: ocrCanon || null,
      photo_url: item.url,
      photo_id: item.photo_id,
      source_url: item.source_url,
      series: item.series,
      ocr_texts: texts.slice(0,6),
      ocr_candidates: cands.map(c=>c.canon),
      lev_dist: levDist,
      perm_match: permMatch,
      sub_overlap: subOverlap,
    };
    writeFileSync(outPath, JSON.stringify(rec) + '\n', {flag:'a'});
  }
  console.error(`progress ${Math.min(i+batchSize, items.length)}/${items.length} checked=${checked} match=${same} mismatch=${mismatches} noRead=${noRead}`);
}
