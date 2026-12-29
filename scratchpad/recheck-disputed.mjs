if (process.env.ALLOW_LEGACY_REASSIGN !== '1') { console.error('Скрипт отключён: перенос/удаление фото между карточками по слабым признакам запрещены. Используйте scripts/repair-photo-registry.mjs и scripts/photo-dedup-safe.mjs (см. docs/PHOTO-DEDUP.md).'); process.exit(1); }
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all, run, get } from '../server/db.mjs';

const args = process.argv.slice(2);
const value = (name, fb) => { const h = args.find(a => a.startsWith(`--${name}=`)); return h ? Number(h.split('=')[1]) : fb; };
const LIMIT = value('limit', 50);
const OFFSET = value('offset', 0);
const DRY = args.includes('--dry-run');
const CROPS = '/tmp/recheck-disputed';
const LOG = join(ROOT, 'data', 'recheck-disputed-log.jsonl');

const H = { A:'А',B:'В',E:'Е',K:'К',M:'М',H:'Н',O:'О',P:'Р',C:'С',T:'Т',Y:'У',X:'Х',I:'І',N:'Н',R:'Р',D:'Д',F:'Ф',G:'Г',J:'Л',L:'Л',Q:'О',S:'С',U:'Ц',V:'В',W:'Ш',Z:'З' };
function canon(s){ return [...String(s||'').toUpperCase()].map(ch=>H[ch]||ch).join('').replace(/[^0-9А-ЯЁІЇ]/g,''); }
function lev(a,b){ if(a===b)return 0; const m=b.length; let prev=Array.from({length:m+1},(_,i)=>i); for(let i=1;i<=a.length;i++){const cur=[i]; for(let j=1;j<=m;j++) cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1)); prev=cur;} return prev[m]; }

function detectAndOcr(photoPath) {
  mkdirSync(CROPS, { recursive: true });
  const input = join(CROPS, 'input.json');
  writeFileSync(input, JSON.stringify({ images: [photoPath] }));
  const outdir = join(CROPS, `batch-${Date.now()}`);
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-detect.py'), outdir, input], { encoding: 'utf8', timeout: 120000, maxBuffer: 16*1024*1024 });
  if (res.status !== 0) return [];
  let detected = [];
  try { detected = JSON.parse(res.stdout || '{"images":[]}').images || []; } catch { return []; }
  const img = detected[0];
  if (!img || img.verdict !== 'plate') return [];
  const paths = [];
  for (const c of img.candidates || []) {
    for (const k of ['crop','crop_bin','crop_deskew','crop_deskew_bin']) if (c[k]) paths.push(c[k]);
    for (const k of Object.keys(c)) if (k.startsWith('crop_rot')) paths.push(c[k]);
  }
  const texts = [];
  const uniq = [...new Set(paths.filter(p => p && existsSync(p)))];
  if (uniq.length) {
    const pin = join(CROPS, 'paddle.json'); writeFileSync(pin, JSON.stringify(uniq));
    const pres = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), pin], { encoding: 'utf8', timeout: 120000, maxBuffer: 8*1024*1024 });
    if (pres.status === 0) try { const po = JSON.parse(pres.stdout || '{}'); for (const p of uniq) if (po[p]) texts.push(...po[p]); } catch {}
  }
  const fullPin = join(CROPS, 'paddle-full.json'); writeFileSync(fullPin, JSON.stringify([photoPath]));
  const fullRes = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), fullPin], { encoding: 'utf8', timeout: 120000, maxBuffer: 8*1024*1024 });
  if (fullRes.status === 0) try { const po = JSON.parse(fullRes.stdout || '{}'); if (po[photoPath]) texts.push(...po[photoPath]); } catch {}
  return texts;
}

// cars index by canon plate
const cars = all('SELECT id, registry_no, plate FROM cars');
const byCanon = new Map();
for (const c of cars) { const k = canon(c.plate); if (!k) continue; if (!byCanon.has(k)) byCanon.set(k, []); byCanon.get(k).push(c); }

async function main() {
  const rows = all('SELECT p.id, p.url, p.car_id, c.plate, c.registry_no FROM photos p JOIN cars c ON c.id=p.car_id WHERE p.disputed=1');
  const sample = rows.slice(OFFSET, OFFSET + LIMIT);
  console.log(`disputed total: ${rows.length}, processing ${sample.length} (offset ${OFFSET})`);
  let restored=0, moved=0, still=0, noOcr=0;
  for (const r of sample) {
    const photoPath = join(ROOT, 'public', r.url);
    if (!existsSync(photoPath)) { noOcr++; continue; }
    const texts = detectAndOcr(photoPath);
    const ocrCanon = texts.map(t => canon(t)).filter(Boolean);
    const goldCanon = canon(r.plate);
    let bestDist = 99, bestOcr = '';
    for (const oc of ocrCanon) { const d = lev(oc, goldCanon); if (d < bestDist) { bestDist = d; bestOcr = oc; } }
    // also check LCS
    let lcs = 0;
    for (let i = 0; i < bestOcr.length; i++) for (let j = 0; j < goldCanon.length; j++) {
      let k = 0; while (i+k < bestOcr.length && j+k < goldCanon.length && bestOcr[i+k] === goldCanon[j+k]) k++; if (k > lcs) lcs = k;
    }
    const restore = (bestDist <= 4 && bestOcr.length >= 4) || (lcs >= 3 && bestOcr.length >= 3);

    // candidate move: does any OCR candidate match another car exactly?
    let moveTarget = null;
    for (const oc of ocrCanon) {
      const list = byCanon.get(oc);
      if (list) {
        for (const c of list) {
          if (c.id !== r.car_id) { moveTarget = c; break; }
        }
      }
      if (moveTarget) break;
    }

    const entry = { ts: new Date().toISOString(), photo_id: r.id, car_id: r.car_id, gold: r.plate, goldCanon, ocr: bestOcr, dist: bestDist, lcs, restore, move: !!moveTarget, moveTarget: moveTarget ? moveTarget.registry_no : null };
    appendFileSync(LOG, JSON.stringify(entry) + '\n');

    if (restore && !moveTarget) {
      if (!DRY) run('UPDATE photos SET disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?', [r.id]);
      restored++;
      console.log(`  RESTORE ${r.id}: ${r.plate} <- ${bestOcr} (dist ${bestDist})`);
    } else if (moveTarget) {
      if (!DRY) {
        run('UPDATE photos SET car_id=?, disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?', [moveTarget.id, r.id]);
        appendFileSync('data/reassign-log.jsonl', JSON.stringify({ ts: new Date().toISOString(), action: 'recheck_disputed_move', photo_id: r.id, from_car: r.car_id, to_car: moveTarget.id, to_registry: moveTarget.registry_no, ocr: bestOcr, method: 'ocr-move' }) + '\n');
        // keep label
        const row = all('SELECT p.id,p.car_id,c.registry_no,p.url,p.phash FROM photos p LEFT JOIN cars c ON c.id=p.car_id WHERE p.id=?', [r.id])[0];
        if (row) run('INSERT INTO photo_labels (photo_id,car_id,registry_no,url,phash,label,source,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)', [row.id,row.car_id,row.registry_no,row.url,row.phash,'keep','recheck-disputed','OCR move to matching card',new Date().toISOString()]);
      }
      moved++;
      console.log(`  MOVE ${r.id}: ${r.plate} -> ${moveTarget.registry_no} (ocr ${bestOcr})`);
    } else {
      still++;
      console.log(`  keep ${r.id}: ${r.plate} vs ${bestOcr || '—'} (dist ${bestDist})`);
    }
  }
  console.log(`\nИтог: восстановлено ${restored}, перенесено ${moved}, осталось спорных ${still}, без файла ${noOcr}`);
}

main().catch(e => { console.error(e); process.exit(1); });
