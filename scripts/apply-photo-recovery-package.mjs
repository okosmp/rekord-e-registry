#!/usr/bin/env node
// Unified safe package applier for Opel Rekord photo recovery:
//   1) 7 confirmed photo moves between RE-1984-143 and RE-1984-323 (data/photo-correction-plan.json)
//   2) orphan Drive2 photo restore (strict cars.source='drive2' + source_id match, no duplicates)
// Dry-run by default. --apply runs one transaction, creates backup + manifest + report.
// --rollback <manifest> reverts the whole package. --write-package <path> saves the exact plan.
// --package <path> verifies the saved plan against the current DB before applying.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  buildPackage, applyPackage, rollbackPackage,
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
const PLAN_PATH = resolve(getArg('--plan') || join(ROOT, 'data', 'photo-correction-plan.json'));
const PACKAGE_PATH = getArg('--package');
const WRITE_PACKAGE = getArg('--write-package');
const REPORT = getArg('--report');
const REVIEW_PATH = getArg('--review');
const APPLY = hasFlag('--apply');
const ROLLBACK = hasFlag('--rollback');
const BATCH = 'photo-recovery-package';

function fail(msg) { console.error('ERROR:', msg); process.exit(1); }

if (!existsSync(DB_PATH)) fail('db not found: ' + DB_PATH);

if (ROLLBACK) {
  try {
    const res = rollbackPackage(DB_PATH, getArg('--rollback'), { reportPath: REPORT });
    console.log('mode: rollback');
    console.log('db:', DB_PATH);
    console.log('rollback done. restored moves:', res.restoredMoves, ', removed inserts:', res.removedInserts);
    process.exit(0);
  } catch (e) {
    fail(e.message);
  }
}

let allowedOrphanUrls = null;
let reviewByUrl = null;
let reviewUsed = null;
if (REVIEW_PATH) {
  const reviewFile = resolve(REVIEW_PATH);
  if (!existsSync(reviewFile)) fail('review file not found: ' + reviewFile);
  const review = JSON.parse(readFileSync(reviewFile, 'utf8'));
  const photos = Array.isArray(review.photos) ? review.photos : [];
  reviewByUrl = new Map(photos.map(p => [p.url, p]));
  allowedOrphanUrls = new Set(photos.filter(p => p.category === 'confirmed_correct').map(p => p.url));
  reviewUsed = reviewFile;
}

let pkg;
try {
  pkg = buildPackage(DB_PATH, { planPath: PLAN_PATH, publicDir: PUBLIC_DIR, orphanDir: 'drive2', allowedOrphanUrls, reviewByUrl });
} catch (e) {
  fail(e.message);
}

const savedPackage = {
  version: 1,
  generatedAt: new Date().toISOString(),
  batch: BATCH,
  dbPath: DB_PATH,
  planPath: PLAN_PATH,
  stateFingerprint: pkg.stateFingerprint,
  reviewPath: reviewUsed,
  summary: {
    movesPending: pkg.moves.filter(m => m.status === 'pending').length,
    movesAlreadyApplied: pkg.moves.filter(m => m.status === 'already_applied').length,
    orphanInserts: pkg.orphans.length,
    orphanSkipped: pkg.orphanSkipped.length,
  },
  operations: [
    ...pkg.moves.map(m => ({
      type: m.type, status: m.status, photo_id: m.photo_id, url: m.url,
      from_car_id: m.original.car_id, from_car_key: m.original.car_key,
      to_car_id: m.target.car_id, to_car_key: m.target.car_key,
      basis: m.basis, evidence_urls: m.evidence_urls,
    })),
    ...pkg.orphans.map(o => ({
      type: o.type, status: o.status, file: o.file, url: o.url,
      source_id: o.source_id, car_id: o.car_id, registry_no: o.registry_no,
      plate: o.plate, md5: o.md5, position: o.position, basis: o.basis,
    })),
  ],
  skipped: [...pkg.moveSkipped, ...pkg.orphanSkipped],
};

if (WRITE_PACKAGE) {
  const p = resolve(WRITE_PACKAGE);
  writeFileSync(p, JSON.stringify(savedPackage, null, 2));
  console.log('package written:', p);
}

if (PACKAGE_PATH) {
  if (!existsSync(PACKAGE_PATH)) fail('package not found: ' + PACKAGE_PATH);
  const saved = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'));
  const savedMoves = (saved.operations || []).filter(o => o.type === 'move_photo' && o.status === 'pending');
  const curMoves = new Map(pkg.moves.map(m => [m.photo_id, m]));
  if (savedMoves.length !== pkg.moves.length) fail('package mismatch: move count differs from saved package');
  for (const sm of savedMoves) {
    const cm = curMoves.get(sm.photo_id);
    if (!cm) fail('package mismatch: move photo ' + sm.photo_id + ' missing in current plan');
    if (cm.original.car_id !== sm.from_car_id || cm.target.car_id !== sm.to_car_id) {
      fail('package mismatch: move ' + sm.photo_id + ' has different cars than saved package');
    }
    if (cm.status === 'pending' && (cm.url !== sm.url)) fail('package mismatch: move ' + sm.photo_id + ' url differs');
  }
  const savedOrphans = (saved.operations || []).filter(o => o.type === 'restore_orphan_photo');
  const pendingUrls = new Set(pkg.orphans.map(o => o.url));
  const nothingPending = pkg.moves.every(m => m.status === 'already_applied') && pkg.orphans.length === 0;
  if (!nothingPending) {
    if (!saved.stateFingerprint) fail('package has no stateFingerprint; regenerate the package from the current DB');
    if (saved.stateFingerprint !== pkg.stateFingerprint) {
      fail('stale package: DB state differs from the state used to build ' + PACKAGE_PATH + '; regenerate the package');
    }
  }
  const dbCheck = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const byUrl = dbCheck.prepare('SELECT id, car_id FROM photos WHERE url = ?');
    for (const so of savedOrphans) {
      if (pendingUrls.has(so.url)) continue;
      const rows = byUrl.all(so.url);
      if (rows.length !== 1 || rows[0].car_id !== so.car_id) {
        fail('package mismatch: orphan ' + so.url + ' is neither pending nor already in its target card');
      }
    }
    for (const op of pkg.orphans) {
      if (!savedOrphans.some(so => so.url === op.url && so.car_id === op.car_id && so.md5 === op.md5)) {
        fail('package mismatch: unsaved orphan operation ' + op.url);
      }
    }
    if (pendingUrls.size !== savedOrphans.length && pkg.moves.some(m => m.status === 'pending')) {
      fail('package mismatch: orphan set partly applied and moves still pending');
    }
  } finally {
    dbCheck.close();
  }
}

console.log('mode:', APPLY ? 'apply' : 'dry-run');
console.log('db:', DB_PATH);
console.log('moves pending:', pkg.moves.filter(m => m.status === 'pending').length,
  ', already applied:', pkg.moves.filter(m => m.status === 'already_applied').length);
console.log('orphan inserts:', pkg.orphans.length, ', orphan skipped:', pkg.orphanSkipped.length);
const skipByReason = {};
for (const s of pkg.orphanSkipped) skipByReason[s.reason] = (skipByReason[s.reason] || 0) + 1;
console.log('skipped reasons:', JSON.stringify(skipByReason));
for (const s of pkg.moveSkipped) console.log('move skipped:', s.photo_id, s.reason);

if (!APPLY) {
  for (const m of pkg.moves.filter(m => m.status === 'pending')) console.log('  move photo', m.photo_id, m.original.car_key, '->', m.target.car_key);
  console.log('DRY RUN: no changes made.');
}

try {
  const res = applyPackage(DB_PATH, pkg, { apply: APPLY, batch: BATCH, reportPath: REPORT });
  if (res.alreadyApplied) {
    console.log('ALREADY APPLIED: nothing to do (no changes made).');
  } else if (APPLY) {
    console.log('apply done. moves:', res.report.summary.appliedMoves, ', inserted:', res.report.summary.insertedOrphans);
    console.log('backup:', res.backupFile);
    console.log('manifest:', res.manifestFile);
    console.log('photos:', res.report.summary.photosBefore, '->', res.report.summary.photosAfter);
    console.log('hidden:', res.report.summary.hiddenBefore, '->', res.report.summary.hiddenAfter,
      ', disputed:', res.report.summary.disputedBefore, '->', res.report.summary.disputedAfter);
  }
} catch (e) {
  fail(e.message);
}
