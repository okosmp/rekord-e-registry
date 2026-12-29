// Shared core for photo recovery operations:
//  - confirmed car_id moves (from data/photo-correction-plan.json)
//  - restoring orphan Drive2 photo files (file on disk, no photo row) to the
//    card whose cars.source='drive2' and cars.source_id matches the file prefix.
// Safety rules:
//  - dry-run by default; --apply required for changes
//  - one transaction for the whole package
//  - backup via VACUUM INTO + originals manifest before changes
//  - rollback restores exact original values and removes inserted rows
//  - no photo is hidden, disputed or deleted for uncertainty
//  - no pHash-only matches, no ambiguous source_id matches
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync,
  appendFileSync, statSync, unlinkSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';

export const ORPHAN_CAPTION = 'фото Drive2.ru';

export function md5File(path) {
  return createHash('md5').update(readFileSync(path)).digest('hex');
}

export function getDb(dbPath, readOnly) {
  const db = new DatabaseSync(dbPath, readOnly ? { readOnly: true } : {});
  db.exec('PRAGMA busy_timeout = 30000;');
  return db;
}

function carKey(db, id) {
  const r = db.prepare('SELECT registry_no FROM cars WHERE id = ?').get(id);
  return r ? r.registry_no : null;
}

// ---------- moves from correction plan ----------
export function buildMoveOps(db, planPath) {
  const ops = [];
  const skipped = [];
  if (!planPath || !existsSync(planPath)) return { ops, skipped };
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  const rawMoves = Array.isArray(plan.moves) ? plan.moves : [];
  const seen = new Set();
  for (const m of rawMoves) {
    if (!m.old_car_id || !m.new_car_id) {
      skipped.push({ type: 'move_photo', photo_id: m.photo_id ?? null, reason: 'no_target_card' });
      continue;
    }
    if (m.old_car_id === m.new_car_id) {
      skipped.push({ type: 'move_photo', photo_id: m.photo_id ?? null, reason: 'same_card' });
      continue;
    }
    if (m.duplicate_in_target) {
      skipped.push({ type: 'move_photo', photo_id: m.photo_id ?? null, reason: 'duplicate_in_target' });
      continue;
    }
    if (seen.has(m.photo_id)) throw new Error('duplicate photo_id in correction plan: ' + m.photo_id);
    seen.add(m.photo_id);
    const oldCar = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(m.old_car_id);
    const newCar = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?').get(m.new_car_id);
    if (!oldCar) throw new Error('old car not found in DB: ' + m.old_car_id);
    if (!newCar) throw new Error('new car not found in DB: ' + m.new_car_id);
    const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(m.photo_id);
    if (!p) throw new Error('photo not found in DB: ' + m.photo_id);
    let status;
    if (p.car_id === m.old_car_id) {
      if (Number(p.hidden || 0) !== 0 || Number(p.disputed || 0) !== 0) {
        throw new Error('photo ' + m.photo_id + ' is hidden or disputed; refusing to move and reset flags');
      }
      const dup = db.prepare('SELECT id FROM photos WHERE car_id = ? AND url = ?').get(m.new_car_id, p.url);
      if (dup) throw new Error('duplicate URL in target car for photo ' + m.photo_id + ': existing photo ' + dup.id);
      status = 'pending';
    } else if (p.car_id === m.new_car_id) {
      status = 'already_applied';
    } else {
      throw new Error('plan mismatch: photo ' + m.photo_id + ' is in ' + p.car_id + ', plan expects ' + m.old_car_id);
    }
    ops.push({
      type: 'move_photo',
      status,
      photo_id: m.photo_id,
      url: p.url,
      basis: m.evidence || 'confirmed wrong assignment',
      evidence_urls: m.evidence_urls || [],
      confidence: m.confidence || null,
      original: {
        car_id: m.old_car_id,
        car_key: oldCar.registry_no,
        hidden: status === 'pending' ? (p.hidden ?? 0) : 0,
        hidden_reason: status === 'pending' ? (p.hidden_reason ?? null) : null,
        disputed: status === 'pending' ? (p.disputed ?? 0) : 0,
        disputed_reason: status === 'pending' ? (p.disputed_reason ?? null) : null,
        disputed_at: status === 'pending' ? (p.disputed_at ?? null) : null,
      },
      target: {
        car_id: m.new_car_id,
        car_key: newCar.registry_no,
      },
      old_car_key: m.old_car_key || oldCar.registry_no,
      new_car_key: m.new_car_key || newCar.registry_no,
    });
  }
  return { ops, skipped };
}

// ---------- orphan Drive2 restore ----------
export function buildOrphanOps(db, publicDir, dir = 'drive2', opts = {}) {
  const allowedUrls = opts.allowedUrls || null;
  const reviewByUrl = opts.reviewByUrl || null;
  const ops = [];
  const skipped = [];
  const dirPath = join(publicDir, 'images', dir);
  if (!existsSync(dirPath)) return { ops, skipped };
  const photoUrls = new Set(db.prepare('SELECT url FROM photos').all().map(r => r.url));
  const files = readdirSync(dirPath).filter(f => statSync(join(dirPath, f)).isFile()).sort();
  const photosByCar = new Map();
  const maxPosByCar = new Map();
  const md5Cache = new Map();
  const batchHashes = new Map(); // md5 -> url within this batch/DB
  const hashOf = (p) => {
    if (!md5Cache.has(p)) md5Cache.set(p, md5File(p));
    return md5Cache.get(p);
  };

  for (const file of files) {
    const url = '/images/' + dir + '/' + file;
    if (photoUrls.has(url)) continue; // not an orphan (already in DB)
    const m = file.match(/^(\d+)-/);
    if (!m) {
      skipped.push({ type: 'restore_orphan_photo', dir, file, url, reason: 'no_source_id_in_filename' });
      continue;
    }
    const sourceId = m[1];
    // Strict: only drive2 source can claim a drive2 file prefix.
    const cars = db.prepare("SELECT id, registry_no, plate, source, source_id FROM cars WHERE source = 'drive2' AND source_id = ?").all(sourceId);
    if (cars.length === 0) {
      skipped.push({ type: 'restore_orphan_photo', dir, file, url, source_id: sourceId, reason: 'no_drive2_card_with_source_id' });
      continue;
    }
    if (cars.length > 1) {
      skipped.push({ type: 'restore_orphan_photo', dir, file, url, source_id: sourceId, reason: 'ambiguous_source_id_match', candidates: cars.length });
      continue;
    }
    const car = cars[0];
    if (!photosByCar.has(car.id)) {
      const rows = db.prepare('SELECT url, position FROM photos WHERE car_id = ?').all(car.id);
      photosByCar.set(car.id, rows);
      let maxPos = -1;
      for (const r of rows) if (Number.isFinite(r.position) && r.position > maxPos) maxPos = r.position;
      maxPosByCar.set(car.id, maxPos);
    }
    const fileHash = hashOf(join(dirPath, file));
    // Exact content duplicate of an existing photo in the same car -> skip (no duplicate row).
    let dupUrl = null;
    for (const r of photosByCar.get(car.id)) {
      if (!r.url.startsWith('/images/')) continue;
      const p = join(publicDir, r.url);
      if (!existsSync(p)) continue;
      if (hashOf(p) === fileHash) { dupUrl = r.url; break; }
    }
    if (dupUrl) {
      skipped.push({
        type: 'restore_orphan_photo', dir, file, url, source_id: sourceId, car_id: car.id,
        registry_no: car.registry_no, md5: fileHash, reason: 'exact_duplicate_of_existing_photo',
        existing_url: dupUrl,
      });
      continue;
    }
    // Same content already planned earlier in this batch (e.g. two orphan copies).
    if (batchHashes.has(fileHash)) {
      skipped.push({
        type: 'restore_orphan_photo', dir, file, url, source_id: sourceId, car_id: car.id,
        registry_no: car.registry_no, md5: fileHash, reason: 'exact_duplicate_in_batch',
        existing_url: batchHashes.get(fileHash),
      });
      continue;
    }
    // Optional attribution review allowlist: only photos explicitly marked
    // confirmed_correct may be restored automatically.
    if (allowedUrls && !allowedUrls.has(url)) {
      const rev = reviewByUrl ? reviewByUrl.get(url) : null;
      skipped.push({
        type: 'restore_orphan_photo', dir, file, url, source_id: sourceId,
        car_id: car.id, registry_no: car.registry_no, md5: fileHash,
        reason: 'excluded_by_attribution_review',
        review_category: rev ? rev.category : null,
        review_basis: rev ? rev.basis : null,
      });
      continue;
    }
    const nextPos = maxPosByCar.get(car.id) + 1;
    maxPosByCar.set(car.id, nextPos);
    batchHashes.set(fileHash, url);
    ops.push({
      type: 'restore_orphan_photo',
      status: 'pending',
      file,
      dir,
      url,
      source_id: sourceId,
      car_id: car.id,
      registry_no: car.registry_no,
      plate: car.plate,
      md5: fileHash,
      position: nextPos,
      kind: 'listing',
      caption: ORPHAN_CAPTION,
      basis: 'file on disk, no photo row; cars.source=drive2 and cars.source_id=' + sourceId + ' matches filename prefix; content MD5 not present in car',
    });
  }
  return { ops, skipped };
}

export function computeStateFingerprint(db, pkg) {
  // Hash every column of every row in cars and photos. This binds the package
  // to the exact DB state: any change to an existing photo (all fields,
  // including car_id/url/hidden/disputed/phash/year/caption), any car card
  // field (registry_no/plate/source/source_id/...), and any insert or delete
  // in these tables changes the fingerprint and makes the package stale.
  // File contents of orphan photos are covered by per-op md5 in the package.
  const h = createHash('sha256');
  const feed = (x) => h.update(JSON.stringify(x));
  for (const table of ['cars', 'photos']) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    feed({ table, cols });
    const select = 'SELECT ' + cols.map(c => '"' + c.replace(/"/g, '""') + '"').join(',') + ' FROM ' + table + ' ORDER BY id';
    for (const row of db.prepare(select).all()) {
      feed(cols.map(c => row[c]));
    }
  }
  return h.digest('hex');
}

export function buildPackage(dbPath, { planPath = null, publicDir, orphanDir = 'drive2', allowedOrphanUrls = null, reviewByUrl = null } = {}) {
  const db = getDb(dbPath, true);
  try {
    const m = buildMoveOps(db, planPath);
    const o = buildOrphanOps(db, publicDir, orphanDir, { allowedUrls: allowedOrphanUrls, reviewByUrl });
    const photosBefore = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
    const pkg = {
      moves: m.ops,
      moveSkipped: m.skipped,
      orphans: o.ops,
      orphanSkipped: o.skipped,
      photosBefore,
    };
    pkg.stateFingerprint = computeStateFingerprint(db, pkg);
    return pkg;
  } finally {
    db.close();
  }
}

export function packageFingerprint(pkg) {
  const norm = {
    moves: pkg.moves
      .filter(o => o.status === 'pending')
      .map(o => ({ photo_id: o.photo_id, from: o.original.car_id, to: o.target.car_id }))
      .sort((a, b) => a.photo_id - b.photo_id),
    orphans: pkg.orphans
      .map(o => ({ url: o.url, car_id: o.car_id, md5: o.md5 }))
      .sort((a, b) => a.url.localeCompare(b.url)),
  };
  return JSON.stringify(norm);
}

function checkInsertedUrls(db, urls, expectPresent) {
  const q = db.prepare('SELECT COUNT(*) c FROM photos WHERE url = ?');
  for (const url of urls) {
    const c = q.get(url).c;
    if (expectPresent && c !== 1) throw new Error('verify failed: inserted url count ' + c + ' for ' + url);
    if (!expectPresent && c !== 0) throw new Error('verify failed: url still present after rollback: ' + url);
    const bad = db.prepare('SELECT car_id, COUNT(*) c FROM photos WHERE url = ? GROUP BY car_id HAVING c > 1').all(url);
    if (bad.length) throw new Error('duplicate rows for url after apply: ' + url);
  }
  const nullCar = db.prepare('SELECT COUNT(*) c FROM photos WHERE car_id IS NULL OR car_id = \'\'').get().c;
  if (nullCar > 0) throw new Error('photos without car_id after apply: ' + nullCar);
}

// ---------- apply / dry-run ----------
export function applyPackage(dbPath, pkg, opts = {}) {
  const { apply = false, batch = 'photo-recovery-package', reportPath = null } = opts;
  const pendingMoves = pkg.moves.filter(o => o.status === 'pending');
  const alreadyMoves = pkg.moves.filter(o => o.status === 'already_applied');
  const orphanOps = pkg.orphans;

  if (alreadyMoves.length > 0 && pendingMoves.length > 0) {
    throw new Error('mixed state: ' + alreadyMoves.length + ' move(s) already applied, ' + pendingMoves.length + ' pending; refusing');
  }
  const nothingPending = pendingMoves.length === 0 && orphanOps.length === 0;
  const alreadyApplied = nothingPending && (alreadyMoves.length > 0 || apply);

  const db = getDb(dbPath, !apply);
  try {
    const photosBefore = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
    const hiddenBefore = db.prepare('SELECT COUNT(*) c FROM photos WHERE COALESCE(hidden,0)=1').get().c;
    const disputedBefore = db.prepare('SELECT COUNT(*) c FROM photos WHERE COALESCE(disputed,0)=1').get().c;
    const dupGroupsBefore = db.prepare('SELECT COUNT(*) c FROM (SELECT car_id,url FROM photos GROUP BY car_id,url HAVING COUNT(*)>1)').get().c;

    const operations = [];
    for (const o of pkg.moves) {
      operations.push({
        type: o.type,
        photo_id: o.photo_id,
        url: o.url,
        basis: o.basis,
        evidence_urls: o.evidence_urls,
        original: o.original,
        target: o.target,
        result: o.status === 'pending' ? (apply ? 'applied' : 'planned') : 'already_applied',
        checks: o.status === 'pending' ? ['source card exists', 'target card exists', 'photo not hidden', 'photo not disputed', 'no duplicate url in target'] : ['already in target card'],
      });
    }
    for (const o of orphanOps) {
      operations.push({
        type: o.type,
        file: o.file,
        url: o.url,
        source_id: o.source_id,
        basis: o.basis,
        md5: o.md5,
        original: null,
        target: {
          car_id: o.car_id,
          registry_no: o.registry_no,
          plate: o.plate,
          position: o.position,
          kind: o.kind,
          caption: o.caption,
        },
        result: apply ? 'inserted' : 'planned',
        checks: ['unique drive2 source_id match', 'no existing row for url', 'md5 not duplicated in target car'],
      });
    }
    const report = {
      version: 1,
      generatedAt: new Date().toISOString(),
      mode: apply ? 'apply' : 'dry-run',
      dbPath,
      batch,
      runId: null,
      backupFile: null,
      manifestFile: null,
      summary: {
        plannedMoves: pendingMoves.length,
        alreadyAppliedMoves: alreadyMoves.length,
        plannedOrphanInserts: orphanOps.length,
        photosBefore,
        photosAfter: photosBefore,
        hiddenBefore,
        hiddenAfter: hiddenBefore,
        disputedBefore,
        disputedAfter: disputedBefore,
        orphanSkipped: pkg.orphanSkipped.length,
      },
      operations,
      skipped: [...pkg.moveSkipped, ...pkg.orphanSkipped],
    };

    if (!apply || alreadyApplied) {
      if (!apply && reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2));
      return { applied: false, alreadyApplied, report };
    }

    // Backup + manifest next to DB.
    const backupDir = join(dirname(dbPath), 'backups');
    mkdirSync(backupDir, { recursive: true });
    const runId = new Date().toISOString().replace(/[-:.TZ]/g, '') + '-' + randomUUID().slice(0, 8);
    const backupFile = join(backupDir, batch + '-' + runId + '.db');
    const manifestFile = join(backupDir, batch + '-' + runId + '-manifest.json');
    if (existsSync(backupFile) || existsSync(manifestFile)) throw new Error('run ID collision: ' + runId);
    db.exec("VACUUM INTO '" + backupFile.replace(/'/g, "''") + "'");
    if (!existsSync(backupFile)) throw new Error('backup creation failed: ' + backupFile);
    const backupMd5 = md5File(backupFile);
    const backupCheck = new DatabaseSync(backupFile, { readOnly: true });
    try {
      const bc = backupCheck.prepare('SELECT COUNT(*) c FROM photos').get().c;
      if (bc !== photosBefore) throw new Error('backup photo count mismatch: ' + bc + ' != ' + photosBefore);
    } finally {
      backupCheck.close();
    }

    const originals = pendingMoves.map(o => ({
      id: o.photo_id,
      old_car_id: o.original.car_id,
      old_car_key: o.original.car_key,
      target_car_id: o.target.car_id,
      target_car_key: o.target.car_key,
      hidden: o.original.hidden,
      hidden_reason: o.original.hidden_reason,
      disputed: o.original.disputed,
      disputed_reason: o.original.disputed_reason,
      disputed_at: o.original.disputed_at,
    }));
    const inserts = [];
    const journal = [];
    const ts = new Date().toISOString();
    const batchId = batch + '-' + runId;
    let manifestWritten = false;

    let committed = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const moveStmt = db.prepare('UPDATE photos SET car_id = ?, hidden = 0, hidden_reason = NULL, disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE id = ?');
      const insertStmt = db.prepare('INSERT INTO photos (car_id, url, caption, kind, position, created_at, hidden, hidden_reason, disputed, disputed_reason) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 0, NULL)');
      const logStmt = db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                                  VALUES (?,?,?,?,?,?,?,?,?)`);
      const getPhoto = db.prepare('SELECT * FROM photos WHERE id = ?');
      const getCar = db.prepare('SELECT id, registry_no FROM cars WHERE id = ?');
      const urlExists = db.prepare('SELECT id FROM photos WHERE url = ?');
      const dupTarget = db.prepare('SELECT id FROM photos WHERE car_id = ? AND url = ?');
      const photoCount = db.prepare('SELECT COUNT(*) c FROM photos');

      let moved = 0;
      for (const o of pendingMoves) {
        const p = getPhoto.get(o.photo_id);
        if (!p) throw new Error('photo missing before move: ' + o.photo_id);
        if (p.car_id !== o.original.car_id) throw new Error('photo ' + o.photo_id + ' changed car before move');
        if (Number(p.hidden || 0) !== 0 || Number(p.disputed || 0) !== 0) throw new Error('photo ' + o.photo_id + ' became hidden/disputed before move');
        const dup = dupTarget.get(o.target.car_id, p.url);
        if (dup) throw new Error('duplicate URL in target car for photo ' + o.photo_id + ': existing photo ' + dup.id);
        const res = moveStmt.run(o.target.car_id, o.photo_id);
        if (res.changes !== 1) throw new Error('expected 1 changed row for move ' + o.photo_id + ', got ' + res.changes);
        moved++;
        logStmt.run(ts, o.original.car_id, o.original.car_key, 'update', 'photo.car_id', o.original.car_id, o.target.car_id,
          'confirmed move: photo #' + o.photo_id + ' from ' + o.original.car_key + ' to ' + o.target.car_key + ': ' + o.basis, batchId);
        journal.push(JSON.stringify({
          ts, batch: batchId, action: 'move_confirmed', photo_id: o.photo_id,
          from_car_id: o.original.car_id, from_car_key: o.original.car_key,
          to_car_id: o.target.car_id, to_car_key: o.target.car_key,
          evidence: o.basis, evidence_urls: o.evidence_urls || [],
        }));
        const op = operations.find(x => x.type === 'move_photo' && x.photo_id === o.photo_id);
        if (op) {
          op.result = 'applied_verified';
          op.checks = [...new Set([...op.checks, 'row updated: car_id=' + o.target.car_id, 'hidden=0 untouched', 'disputed=0 untouched'])];
        }
      }

      let inserted = 0;
      for (const o of orphanOps) {
        const car = getCar.get(o.car_id);
        if (!car) throw new Error('target car missing: ' + o.car_id);
        const existing = urlExists.get(o.url);
        if (existing) throw new Error('photo url already exists before insert: ' + o.url + ' (photo ' + existing.id + ')');
        const res = insertStmt.run(o.car_id, o.url, o.caption, o.kind, o.position, ts);
        if (res.changes !== 1) throw new Error('insert failed for ' + o.url);
        const photoId = Number(res.lastInsertRowid);
        inserts.push({
          photo_id: photoId,
          url: o.url,
          car_id: o.car_id,
          registry_no: o.registry_no,
          position: o.position,
          md5: o.md5,
        });
        inserted++;
        logStmt.run(ts, o.car_id, o.registry_no, 'create', 'photo', null, o.url,
          'restored orphan photo from file ' + o.file + ' by cars.source_id=' + o.source_id + ' (md5 ' + o.md5 + ')', batchId);
        journal.push(JSON.stringify({
          ts, batch: batchId, action: 'restore_orphan_photo', photo_id: photoId,
          url: o.url, file: o.file, source_id: o.source_id, car_id: o.car_id,
          registry_no: o.registry_no, md5: o.md5, position: o.position,
        }));
        const op = operations.find(x => x.type === 'restore_orphan_photo' && x.url === o.url);
        if (op) {
          op.photo_id = photoId;
          op.result = 'inserted_verified';
          op.checks = [...new Set([...op.checks, 'row inserted: id=' + photoId + ', car_id=' + o.car_id, 'hidden=0', 'disputed=0'])];
        }
      }

      // In-transaction verification.
      if (moved !== pendingMoves.length) throw new Error('move count mismatch');
      if (inserted !== orphanOps.length) throw new Error('insert count mismatch');
      for (const o of pendingMoves) {
        const p = getPhoto.get(o.photo_id);
        if (!p || p.car_id !== o.target.car_id) throw new Error('verify failed: photo ' + o.photo_id + ' not in target car');
        if (Number(p.hidden || 0) !== 0 || Number(p.disputed || 0) !== 0) throw new Error('verify failed: photo ' + o.photo_id + ' flags');
      }
      for (const ins of inserts) {
        const p = getPhoto.get(ins.photo_id);
        if (!p || p.car_id !== ins.car_id || p.url !== ins.url) throw new Error('verify failed: inserted photo ' + ins.photo_id);
      }
      const afterCount = photoCount.get().c;
      if (afterCount !== photosBefore + inserted) throw new Error('verify failed: photo count ' + afterCount + ' != ' + (photosBefore + inserted));
      checkInsertedUrls(db, inserts.map(x => x.url), true);

      const photosAfter = photoCount.get().c;
      const hiddenAfter = db.prepare('SELECT COUNT(*) c FROM photos WHERE COALESCE(hidden,0)=1').get().c;
      const disputedAfter = db.prepare('SELECT COUNT(*) c FROM photos WHERE COALESCE(disputed,0)=1').get().c;
      const dupGroupsAfter = db.prepare('SELECT COUNT(*) c FROM (SELECT car_id,url FROM photos GROUP BY car_id,url HAVING COUNT(*)>1)').get().c;
      if (hiddenAfter !== hiddenBefore) throw new Error('verify failed: hidden count changed');
      if (disputedAfter !== disputedBefore) throw new Error('verify failed: disputed count changed');
      if (dupGroupsAfter !== dupGroupsBefore) throw new Error('verify failed: duplicate car_id+url groups changed (' + dupGroupsBefore + ' -> ' + dupGroupsAfter + ')');

      const manifest = {
        version: 2,
        batch,
        runId,
        batchId,
        dbPath,
        backupFile,
        backupMd5,
        stateFingerprint: pkg.stateFingerprint || null,
        originals,
        inserts,
        photosBefore,
        photosAfter: photosBefore + inserted,
      };
      writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), { flag: 'wx' });
      manifestWritten = true;
      db.exec('COMMIT');
      committed = true;

      report.runId = runId;
      report.batchId = batchId;
      report.backupFile = backupFile;
      report.manifestFile = manifestFile;
      report.summary.photosAfter = photosAfter;
      report.summary.hiddenAfter = hiddenAfter;
      report.summary.disputedAfter = disputedAfter;
      report.summary.appliedMoves = moved;
      report.summary.insertedOrphans = inserted;
      report.verification = {
        ok: true,
        checks: ['target cards exist', 'photo count increased by inserts only', 'no new duplicate rows for inserted urls',
          'duplicate car_id+url groups unchanged (' + dupGroupsBefore + ')', 'hidden count unchanged',
          'disputed count unchanged', 'all rows match target state'],
      };

      appendFileSync(join(dirname(dbPath), 'photo-recovery-log.jsonl'), journal.join('\n') + (journal.length ? '\n' : ''));
      if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2));
      return { applied: true, alreadyApplied: false, report, backupFile, manifestFile };
    } catch (e) {
      if (!committed) {
        try { db.exec('ROLLBACK'); } catch {}
        if (manifestWritten && existsSync(manifestFile)) { try { unlinkSync(manifestFile); } catch {} }
      }
      throw e;
    }
  } finally {
    db.close();
  }
}

// ---------- rollback ----------
export function rollbackPackage(dbPath, manifestPath, opts = {}) {
  const { reportPath = null } = opts;
  if (!manifestPath || !existsSync(manifestPath)) throw new Error('manifest not found: ' + manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (![1, 2].includes(manifest.version)) throw new Error('invalid manifest version');
  if (resolve(manifest.dbPath) !== resolve(dbPath)) throw new Error('manifest dbPath mismatch: ' + manifest.dbPath + ' != ' + dbPath);
  if (typeof manifest.backupFile !== 'string' || !existsSync(manifest.backupFile)) throw new Error('backup file missing: ' + manifest.backupFile);
  if (Array.isArray(manifest.inserts) && manifest.inserts.length > 0 && !Array.isArray(manifest.originals)) throw new Error('invalid manifest: originals missing');
  if (!Array.isArray(manifest.originals) || !Array.isArray(manifest.inserts)) throw new Error('invalid manifest: originals/inserts missing');
  if (manifest.backupMd5) {
    const actual = md5File(manifest.backupFile);
    if (actual !== manifest.backupMd5) throw new Error('backup checksum mismatch: backup file was changed or corrupted');
  }
  if (Number.isFinite(manifest.photosBefore)) {
    const bdb = new DatabaseSync(manifest.backupFile, { readOnly: true });
    try {
      const bc = bdb.prepare('SELECT COUNT(*) c FROM photos').get().c;
      if (bc !== manifest.photosBefore) throw new Error('backup photo count mismatch: ' + bc + ' != ' + manifest.photosBefore);
    } finally {
      bdb.close();
    }
  }

  const db = getDb(dbPath, false);
  try {
    const photosBefore = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
    const ts = new Date().toISOString();
    const operations = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      const getPhoto = db.prepare('SELECT * FROM photos WHERE id = ?');
      const restoreStmt = db.prepare('UPDATE photos SET car_id = ?, hidden = ?, hidden_reason = ?, disputed = ?, disputed_reason = ?, disputed_at = ? WHERE id = ?');
      const deleteStmt = db.prepare('DELETE FROM photos WHERE id = ? AND car_id = ? AND url = ?');
      const logStmt = db.prepare(`INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note, batch_id)
                                  VALUES (?,?,?,?,?,?,?,?,?)`);

      let restoredMoves = 0;
      for (const o of manifest.originals) {
        const p = getPhoto.get(o.id);
        if (!p) throw new Error('target photo row missing for move rollback: ' + o.id);
        if (p.car_id !== o.target_car_id) throw new Error('photo ' + o.id + ' is not in expected applied car; refusing rollback');
        const res = restoreStmt.run(o.old_car_id, o.hidden, o.hidden_reason, o.disputed, o.disputed_reason, o.disputed_at, o.id);
        if (res.changes !== 1) throw new Error('expected 1 restored row for photo ' + o.id + ', got ' + res.changes);
        restoredMoves++;
        logStmt.run(ts, o.old_car_id, o.old_car_key, 'update', 'photo.car_id', o.target_car_id, o.old_car_id,
          'rollback move: photo #' + o.id + ' back from ' + o.target_car_key + ' to ' + o.old_car_key, manifest.batchId || manifest.batch);
        operations.push({
          type: 'rollback_move_photo', photo_id: o.id, url: p.url,
          original: { car_id: o.target_car_id, car_key: o.target_car_key, hidden: p.hidden, disputed: p.disputed },
          target: { car_id: o.old_car_id, car_key: o.old_car_key, hidden: o.hidden, hidden_reason: o.hidden_reason, disputed: o.disputed, disputed_reason: o.disputed_reason, disputed_at: o.disputed_at },
          result: 'restored_verified',
        });
      }

      let removedInserts = 0;
      for (const ins of manifest.inserts) {
        const p = getPhoto.get(ins.photo_id);
        if (!p) throw new Error('inserted photo row missing for rollback: ' + ins.photo_id);
        if (p.car_id !== ins.car_id || p.url !== ins.url) throw new Error('inserted photo ' + ins.photo_id + ' changed since apply; refusing rollback');
        if (Number(p.hidden || 0) !== 0 || Number(p.disputed || 0) !== 0) throw new Error('inserted photo ' + ins.photo_id + ' is hidden/disputed; refusing rollback');
        const res = deleteStmt.run(ins.photo_id, ins.car_id, ins.url);
        if (res.changes !== 1) throw new Error('expected 1 deleted row for photo ' + ins.photo_id + ', got ' + res.changes);
        removedInserts++;
        logStmt.run(ts, ins.car_id, ins.registry_no || null, 'delete', 'photo', ins.url, null,
          'rollback restore_orphan_photo: removed photo #' + ins.photo_id + ' inserted from file ' + ins.url + ' (md5 ' + ins.md5 + ')', manifest.batchId || manifest.batch);
        operations.push({
          type: 'rollback_orphan_insert', photo_id: ins.photo_id, url: ins.url,
          original: { car_id: ins.car_id, registry_no: ins.registry_no || null, md5: ins.md5 },
          target: null,
          result: 'removed_verified',
        });
      }

      const photosAfter = db.prepare('SELECT COUNT(*) c FROM photos').get().c;
      const expectedAfter = photosBefore - manifest.inserts.length;
      if (photosAfter !== expectedAfter) throw new Error('rollback count mismatch: ' + photosAfter + ' != ' + expectedAfter);
      checkInsertedUrls(db, manifest.inserts.map(x => x.url), false);
      db.exec('COMMIT');

      const report = {
        version: 1, generatedAt: ts, mode: 'rollback', dbPath, batch: manifest.batch,
        batchId: manifest.batchId || null, manifestFile: manifestPath, backupFile: manifest.backupFile,
        summary: {
          restoredMoves, removedInserts, photosBefore, photosAfter,
          originalPhotosBefore: manifest.photosBefore ?? null, originalPhotosAfter: manifest.photosAfter ?? null,
        },
        operations,
        verification: { ok: true, checks: ['all moved photos restored to original car and flags', 'all inserted rows removed', 'photo count equals pre-apply count', 'no duplicate car_id+url'] },
      };
      appendFileSync(join(dirname(dbPath), 'photo-recovery-log.jsonl'), JSON.stringify({
        ts, batch: manifest.batchId || manifest.batch, action: 'rollback_package',
        restored_moves: restoredMoves, removed_inserts: removedInserts, manifest: manifestPath,
      }) + '\n');
      if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2));
      return { report, restoredMoves, removedInserts };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  } finally {
    db.close();
  }
}
