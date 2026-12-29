#!/usr/bin/env node
// Restore orphan Drive2 photo files (file exists in public/images/drive2, no row in photos).
// Matching is strict: cars.source='drive2' AND cars.source_id = filename numeric prefix, exactly one car.
// Exact content duplicates of photos already in the same car are skipped (no duplicate rows).
// Dry-run by default. --apply writes changes, backup and manifest. --rollback <manifest> reverts.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import {
  buildPackage, applyPackage, rollbackPackage, packageFingerprint,
} from './lib/photo-recovery-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const hasFlag = (f) => args.includes(f);
const DB_PATH = resolve(getArg('--db') || join(ROOT, 'data', 'rekord.db'));
const PUBLIC_DIR = resolve(getArg('--public') || join(ROOT, 'public'));
const ORPHAN_DIR = getArg('--dir') || 'drive2';
const APPLY = hasFlag('--apply');
const ROLLBACK = hasFlag('--rollback');
const REPORT = getArg('--report');
const REVIEW_PATH = getArg('--review');
const BATCH = 'orphan-drive2-restore';

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }

if (!existsSync(DB_PATH)) fail('db not found: ' + DB_PATH);

if (ROLLBACK) {
  try {
    const manifest = getArg('--rollback');
    const res = rollbackPackage(DB_PATH, manifest, { reportPath: REPORT });
    console.log('mode: rollback');
    console.log('db:', DB_PATH);
    console.log('rollback done. removed inserts:', res.removedInserts, ', restored moves:', res.restoredMoves);
    process.exit(0);
  } catch (e) {
    fail(e.message);
  }
}

if (APPLY && !REVIEW_PATH) {
  fail('--apply requires --review <review.json>: automatic restore by source_id alone is disabled. Only orphans marked confirmed_correct in the review may be restored.');
}

let allowedOrphanUrls = null;
let reviewByUrl = null;
if (REVIEW_PATH) {
  const reviewFile = resolve(REVIEW_PATH);
  if (!existsSync(reviewFile)) fail('review file not found: ' + reviewFile);
  const review = JSON.parse(readFileSync(reviewFile, 'utf8'));
  const photos = Array.isArray(review.photos) ? review.photos : [];
  reviewByUrl = new Map(photos.map(p => [p.url, p]));
  allowedOrphanUrls = new Set(photos.filter(p => p.category === 'confirmed_correct').map(p => p.url));
}

let pkg;
try {
  pkg = buildPackage(DB_PATH, { planPath: null, publicDir: PUBLIC_DIR, orphanDir: ORPHAN_DIR, allowedOrphanUrls, reviewByUrl });
} catch (e) {
  fail(e.message);
}

console.log('mode:', APPLY ? 'apply' : 'dry-run');
console.log('db:', DB_PATH);
console.log('dir:', ORPHAN_DIR);
console.log('orphan files found:', pkg.orphans.length + pkg.orphanSkipped.length);
console.log('to restore (unique source_id match, non-duplicate):', pkg.orphans.length);
const skipByReason = {};
for (const s of pkg.orphanSkipped) skipByReason[s.reason] = (skipByReason[s.reason] || 0) + 1;
console.log('skipped:', JSON.stringify(skipByReason));
if (!APPLY) {
  for (const o of pkg.orphans.slice(0, 10)) console.log('  ', o.file, '->', o.registry_no, 'pos', o.position);
  console.log('DRY RUN: no changes made.');
}

try {
  const res = applyPackage(DB_PATH, pkg, { apply: APPLY, batch: BATCH, reportPath: REPORT });
  if (res.alreadyApplied) {
    console.log('ALREADY APPLIED: nothing to do (no changes made).');
  } else if (APPLY) {
    console.log('apply done. inserted:', res.report.summary.insertedOrphans, ', skipped duplicates:', pkg.orphanSkipped.filter(s => s.reason.startsWith('exact_duplicate')).length);
    console.log('backup:', res.backupFile);
    console.log('manifest:', res.manifestFile);
    console.log('photos:', res.report.summary.photosBefore, '->', res.report.summary.photosAfter);
  }
} catch (e) {
  fail(e.message);
}
