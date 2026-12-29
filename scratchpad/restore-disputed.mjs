#!/usr/bin/env node
// Перепроверка спорных фото улучшенным детектором + OCR.
// Восстанавливает фото, где новый OCR совпадает с номером карточки.
//
//   node scratchpad/restore-disputed.mjs [--limit=N] [--offset=N] [--dry-run]
//
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all, run } from '../server/db.mjs';

const args = process.argv.slice(2);
const value = (name, fb) => { const h = args.find(a => a.startsWith(`--${name}=`)); return h ? Number(h.split('=')[1]) : fb; };
const LIMIT = value('limit', 50);
const OFFSET = value('offset', 0);
const DRY = args.includes('--dry-run');
const CROPS = '/tmp/restore-disputed';
const LOG = join(ROOT, 'data', 'restore-disputed-log.jsonl');

function lev(a, b) {
  if (a === b) return 0;
  const m = b.length;
  let prev = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[m];
}

function canonical(s) {
  return (s || '').toUpperCase().replace(/[^А-ЯЁІЇЄҐ0-9]/g, '');
}

function detectAndOcr(photoPath) {
  mkdirSync(CROPS, { recursive: true });
  const input = join(CROPS, 'input.json');
  writeFileSync(input, JSON.stringify({ images: [photoPath] }));
  const outdir = join(CROPS, `batch-${Date.now()}`);
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'plate-detect.py'), outdir, input], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) return [];
  let detected = [];
  try { detected = JSON.parse(res.stdout || '{"images":[]}').images || []; } catch { return []; }
  const img = detected[0];
  if (!img || img.verdict !== 'plate') return [];
  const paths = [];
  for (const c of img.candidates || []) {
    if (c.crop) paths.push(c.crop);
    if (c.crop_bin) paths.push(c.crop_bin);
    if (c.crop_deskew) paths.push(c.crop_deskew);
    if (c.crop_deskew_bin) paths.push(c.crop_deskew_bin);
    for (const k of Object.keys(c)) if (k.startsWith('crop_rot')) paths.push(c[k]);
  }
  const texts = [];
  // PaddleOCR по кропам
  const uniq = [...new Set(paths.filter(p => p && existsSync(p)))];
  if (uniq.length) {
    const pin = join(CROPS, 'paddle.json');
    writeFileSync(pin, JSON.stringify(uniq));
    const pres = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), pin], {
      encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
    });
    if (pres.status === 0) {
      try {
        const po = JSON.parse(pres.stdout || '{}');
        for (const p of uniq) if (po[p]) texts.push(...po[p]);
      } catch {}
    }
  }
  // PaddleOCR по полному фото (иногда читает лучше)
  const fullPin = join(CROPS, 'paddle-full.json');
  writeFileSync(fullPin, JSON.stringify([photoPath]));
  const fullRes = spawnSync('python3', [join(ROOT, 'scripts', 'plate-paddleocr.py'), fullPin], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  });
  if (fullRes.status === 0) {
    try {
      const po = JSON.parse(fullRes.stdout || '{}');
      if (po[photoPath]) texts.push(...po[photoPath]);
    } catch {}
  }
  return texts;
}

async function main() {
  const rows = all(
    `SELECT p.id, p.url, p.car_id, c.plate FROM photos p JOIN cars c ON c.id=p.car_id
     WHERE p.disputed=1 AND p.disputed_reason LIKE '%одиночное фото%'`,
  );
  const sample = rows.slice(OFFSET, OFFSET + LIMIT);
  console.log(`Всего спорных (одиночное фото): ${rows.length}, обрабатываем ${sample.length} (offset ${OFFSET})`);
  let restored = 0, stillDisputed = 0, noOcr = 0;
  for (const r of sample) {
    const photoPath = join(ROOT, 'public', r.url);
    if (!existsSync(photoPath)) { noOcr++; continue; }
    const texts = detectAndOcr(photoPath);
    const ocrCanon = texts.map(t => canonical(t)).filter(Boolean);
    const goldCanon = canonical(r.plate);
    let bestDist = 99;
    let bestOcr = '';
    for (const oc of ocrCanon) {
      const d = lev(oc, goldCanon);
      if (d < bestDist) { bestDist = d; bestOcr = oc; }
    }
    // Находим максимальную общую подстроку между OCR и номером карточки.
    let lcs = 0;
    for (let i = 0; i < bestOcr.length; i++) {
      for (let j = 0; j < goldCanon.length; j++) {
        let k = 0;
        while (i + k < bestOcr.length && j + k < goldCanon.length && bestOcr[i + k] === goldCanon[j + k]) k++;
        if (k > lcs) lcs = k;
      }
    }
    // Восстанавливаем если OCR близок к номеру (dist<=4) или содержит подстроку >=3 символов
    const restore = (bestDist <= 4 && bestOcr.length >= 4) || (lcs >= 3 && bestOcr.length >= 3);
    const entry = { ts: new Date().toISOString(), photo_id: r.id, car_id: r.car_id, gold: r.plate, goldCanon, ocr: bestOcr, dist: bestDist, restore };
    appendFileSync(LOG, JSON.stringify(entry) + '\n');
    if (restore) {
      if (!DRY) {
        run(`UPDATE photos SET disputed=0, disputed_reason=NULL, disputed_at=NULL WHERE id=?`, [r.id]);
      }
      restored++;
      console.log(`  RESTORE photo ${r.id}: ${r.plate} <- ${bestOcr} (dist ${bestDist})`);
    } else {
      stillDisputed++;
      console.log(`  keep photo ${r.id}: ${r.plate} vs ${bestOcr || '—'} (dist ${bestDist})`);
    }
  }
  console.log(`\nИтог: восстановлено ${restored}, осталось спорных ${stillDisputed}, без OCR ${noOcr}`);
}

main().catch(e => { console.error(e); process.exit(1); });
