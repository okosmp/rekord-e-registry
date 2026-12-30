import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const RESTORE = join(ROOT, 'scripts', 'restore-orphan-photos.mjs');
const PACKAGE = join(ROOT, 'scripts', 'apply-photo-recovery-package.mjs');
const RED = 'c1ba98c4-1bf0-468b-8a32-93cee6da8cf2';
const BLUE = 'ad38b3aa-5b01-4952-8d7c-b93431a00626';

function run(script, ...args) {
  try {
    const out = execFileSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out, err: '', code: 0 };
  } catch (e) {
    return { ok: false, out: e.stdout || '', err: e.stderr || '', code: e.status };
  }
}

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'photo-recovery-'));
  const dbPath = join(dir, 'rekord.db');
  const publicDir = join(dir, 'public');
  mkdirSync(join(publicDir, 'images', 'drive2'), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE cars (id TEXT PRIMARY KEY, registry_no TEXT, plate TEXT, source TEXT, source_id TEXT);
    CREATE TABLE photos (
      id INTEGER PRIMARY KEY, car_id TEXT, url TEXT, year INTEGER, caption TEXT, kind TEXT,
      position INTEGER, created_at TEXT, phash TEXT, dhash TEXT, color_hash TEXT, orb_count INTEGER,
      disputed INTEGER DEFAULT 0, disputed_reason TEXT, disputed_at TEXT, angle TEXT, angle_conf REAL,
      photo_type TEXT, photo_type_conf REAL, attr_source TEXT, hidden INTEGER DEFAULT 0, hidden_reason TEXT
    );
    CREATE TABLE changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, car_id TEXT, registry_no TEXT, action TEXT,
      field TEXT, old_value TEXT, new_value TEXT, note TEXT, reverted INTEGER DEFAULT 0, batch_id TEXT
    );
  `);
  db.prepare('INSERT INTO cars VALUES (?,?,?,?,?)').run(RED, 'RE-1984-143', 'A 770 MB 32', 'platesmania', '100');
  db.prepare('INSERT INTO cars VALUES (?,?,?,?,?)').run(BLUE, 'RE-1984-323', 'B 209 TE 32', 'platesmania', '200');
  db.prepare('INSERT INTO cars VALUES (?,?,?,?,?)').run('car-d2-1', 'RE-1986-418', '04 445 НА', 'drive2', '111');
  db.prepare('INSERT INTO cars VALUES (?,?,?,?,?)').run('car-d2-2', 'RE-1986-419', '04 446 НА', 'drive2', '222');
  db.prepare("INSERT INTO photos (id, car_id, url, kind, position, hidden, disputed) VALUES (1, ?, '/images/remote/1.webp', 'listing', 0, 0, 0)").run(RED);
  db.prepare("INSERT INTO photos (id, car_id, url, kind, position, hidden, disputed) VALUES (2, ?, '/images/remote/2.webp', 'listing', 0, 0, 0)").run(BLUE);
  db.prepare("INSERT INTO photos (id, car_id, url, kind, position, hidden, disputed) VALUES (3, 'car-d2-1', '/images/drive2/111-0.jpg', 'listing', 0, 0, 0)").run();
  db.close();
  // Existing photo content used for exact-duplicate detection.
  mkdirSync(join(publicDir, 'images', 'remote'), { recursive: true });
  writeFileSync(join(publicDir, 'images', 'remote', '1.webp'), 'existing-1');
  writeFileSync(join(publicDir, 'images', 'remote', '2.webp'), 'existing-2');
  writeFileSync(join(publicDir, 'images', 'drive2', '111-0.jpg'), 'existing-111-0');
  // Orphans:
  writeFileSync(join(publicDir, 'images', 'drive2', '111-blog-1.jpg'), 'new-111-1');
  writeFileSync(join(publicDir, 'images', 'drive2', '222-blog-1.jpg'), 'new-222-1');
  writeFileSync(join(publicDir, 'images', 'drive2', '222-blog-2.jpg'), 'new-222-1'); // same content as previous orphan
  writeFileSync(join(publicDir, 'images', 'drive2', '111-blog-2.jpg'), 'existing-111-0'); // duplicate of photo 3 content in same car
  writeFileSync(join(publicDir, 'images', 'drive2', '999-blog-1.jpg'), 'no-card');
  writeFileSync(join(publicDir, 'images', 'drive2', 'notanid.jpg'), 'no-id');
  const planPath = join(dir, 'plan.json');
  writeFileSync(planPath, JSON.stringify({
    moves: [
      { photo_id: 1, old_car_id: RED, new_car_id: BLUE, url: '/images/remote/1.webp', evidence: 'test move 1' },
      { photo_id: 2, old_car_id: BLUE, new_car_id: RED, url: '/images/remote/2.webp', evidence: 'test move 2' },
    ],
  }));
  return { dir, dbPath, publicDir, planPath };
}

let envBaseCache = null;
function makeEnvBase() {
  if (envBaseCache) return envBaseCache;
  const e = makeEnv();
  envBaseCache = photoState(e.dbPath);
  rmSync(e.dir, { recursive: true, force: true });
  return envBaseCache;
}

function photoState(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare('SELECT * FROM photos ORDER BY id').all();
  db.close();
  return JSON.stringify(rows);
}

test('restore-orphan-photos: dry-run, apply, repeat, rollback on isolated copy', () => {
  const { dir, dbPath, publicDir } = makeEnv();
  try {
    const base = photoState(dbPath);
    const dry = run(RESTORE, '--db', dbPath, '--public', publicDir, '--report', join(dir, 'dry.json'));
    assert.equal(dry.ok, true, dry.err + dry.out);
    assert.match(dry.out, /to restore \(unique source_id match, non-duplicate\): 2/);
    assert.equal(photoState(dbPath), base);
    assert.equal(existsSync(join(dir, 'backups')), false);

    const noReview = run(RESTORE, '--db', dbPath, '--public', publicDir, '--apply');
    assert.equal(noReview.ok, false);
    assert.match(noReview.err + noReview.out, /requires --review/);
    assert.equal(photoState(dbPath), base);
    const reviewPath = join(dir, 'review.json');
    writeFileSync(reviewPath, JSON.stringify({ photos: [
      { url: '/images/drive2/111-blog-1.jpg', category: 'confirmed_correct', basis: 'test' },
      { url: '/images/drive2/222-blog-1.jpg', category: 'confirmed_correct', basis: 'test' },
    ] }));
    const apply = run(RESTORE, '--db', dbPath, '--public', publicDir, '--review', reviewPath, '--apply', '--report', join(dir, 'apply.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    assert.match(apply.out, /inserted: 2/);
    assert.match(apply.out, /skipped duplicates: 2/);
    const rep = JSON.parse(readFileSync(join(dir, 'apply.json'), 'utf8'));
    assert.equal(rep.operations.length, 2);
    assert.equal(rep.summary.photosBefore, 3);
    assert.equal(rep.summary.photosAfter, 5);
    const skippedReasons = rep.skipped.map(s => s.reason);
    assert.ok(skippedReasons.includes('exact_duplicate_of_existing_photo'));
    assert.ok(skippedReasons.includes('exact_duplicate_in_batch'));
    assert.ok(skippedReasons.includes('no_drive2_card_with_source_id'));

    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT p.url, p.car_id, c.source, c.source_id FROM photos p JOIN cars c ON c.id = p.car_id WHERE p.id > 3 ORDER BY p.id").all();
    db.close();
    assert.equal(rows.length, 2);
    assert.ok(rows.every(r => r.source === 'drive2' && r.source_id === r.url.split('/').pop().split('-')[0]));

    const repeat = run(RESTORE, '--db', dbPath, '--public', publicDir, '--review', reviewPath, '--apply');
    assert.equal(repeat.ok, true, repeat.err + repeat.out);
    assert.match(repeat.out, /ALREADY APPLIED/);
    assert.equal(photoState(dbPath).includes('"url":"/images/drive2/111-blog-1.jpg"'), true);
    const afterApply = photoState(dbPath);
    const manual = new DatabaseSync(dbPath);
    manual.prepare("INSERT INTO photos (id, car_id, url) VALUES (999, ?, '/tmp/extra')").run(RED);
    manual.close();

    const manifest = rep.manifestFile;
    const rb = run(RESTORE, '--db', dbPath, '--public', publicDir, '--rollback', manifest, '--report', join(dir, 'rb.json'));
    assert.equal(rb.ok, true, rb.err + rb.out);
    assert.match(rb.out, /removed inserts: 2/);
    const rb2 = run(RESTORE, '--db', dbPath, '--public', publicDir, '--rollback', manifest);
    assert.equal(rb2.ok, false);
    // The two restored rows are gone; the unrelated extra row remains.
    const db2 = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db2.prepare("SELECT COUNT(*) c FROM photos WHERE url IN ('/images/drive2/111-blog-1.jpg','/images/drive2/222-blog-1.jpg')").get().c, 0);
    assert.equal(db2.prepare('SELECT COUNT(*) c FROM photos WHERE id = 999').get().c, 1);
    db2.close();
    assert.notEqual(afterApply, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-recovery-package: moves + orphan restore, repeat guard, full rollback', () => {
  const { dir, dbPath, publicDir, planPath } = makeEnv();
  try {
    const base = photoState(dbPath);
    const args = ['--db', dbPath, '--public', publicDir, '--plan', planPath];
    const dry = run(PACKAGE, ...args);
    assert.equal(dry.ok, true, dry.err + dry.out);
    assert.equal(photoState(dbPath), base);

    const apply = run(PACKAGE, ...args, '--apply', '--report', join(dir, 'pkg.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    assert.match(apply.out, /apply done. moves: 2 , inserted: 2/);
    const rep = JSON.parse(readFileSync(join(dir, 'pkg.json'), 'utf8'));
    assert.equal(rep.operations.length, 4);
    assert.equal(rep.verification.ok, true);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db.prepare('SELECT car_id FROM photos WHERE id = 1').get().car_id, BLUE);
    assert.equal(db.prepare('SELECT car_id FROM photos WHERE id = 2').get().car_id, RED);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM photos').get().c, 5);
    db.close();

    const repeat = run(PACKAGE, ...args, '--apply');
    assert.equal(repeat.ok, true, repeat.err + repeat.out);
    assert.match(repeat.out, /ALREADY APPLIED/);
    const dbRepeat = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(dbRepeat.prepare('SELECT COUNT(*) c FROM photos').get().c, 5);
    dbRepeat.close();

    const rb = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--rollback', rep.manifestFile, '--report', join(dir, 'pkg-rb.json'));
    assert.equal(rb.ok, true, rb.err + rb.out);
    assert.match(rb.out, /restored moves: 2 , removed inserts: 2/);
    assert.equal(photoState(dbPath), base);
    const rbReport = JSON.parse(readFileSync(join(dir, 'pkg-rb.json'), 'utf8'));
    assert.equal(rbReport.operations.length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-recovery-package: stale package is rejected after DB change', () => {
  const { dir, dbPath, publicDir, planPath } = makeEnv();
  try {
    const pkgPath = join(dir, 'package.json');
    const w = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--write-package', pkgPath);
    assert.equal(w.ok, true, w.err + w.out);
    const saved = JSON.parse(readFileSync(pkgPath, 'utf8'));
    assert.ok(saved.stateFingerprint);
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO photos (id, car_id, url) VALUES (50, ?, '/images/remote/unrelated.webp')").run(RED);
    db.close();
    const before = photoState(dbPath);
    const r = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--package', pkgPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /stale package/);
    assert.equal(photoState(dbPath), before);
    assert.equal(existsSync(join(dir, 'backups')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-recovery-package: partial rollback failure is atomic and leaves backup/manifest intact', () => {
  const { dir, dbPath, publicDir, planPath } = makeEnv();
  try {
    const args = ['--db', dbPath, '--public', publicDir, '--plan', planPath];
    const apply = run(PACKAGE, ...args, '--apply', '--report', join(dir, 'pkg.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    const rep = JSON.parse(readFileSync(join(dir, 'pkg.json'), 'utf8'));
    const mf = JSON.parse(readFileSync(rep.manifestFile, 'utf8'));
    assert.equal(mf.version, 2);
    assert.ok(mf.backupMd5);
    assert.equal(existsSync(mf.backupFile), true);
    const appliedState = photoState(dbPath);
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TRIGGER fail_rollback BEFORE UPDATE ON photos WHEN OLD.id = 1 BEGIN SELECT RAISE(ABORT, 'rollback-boom'); END;");
    db.close();
    const failed = run(PACKAGE, ...args, '--rollback', rep.manifestFile);
    assert.equal(failed.ok, false);
    assert.match(failed.err + failed.out, /rollback-boom/);
    assert.equal(photoState(dbPath), appliedState);
    assert.equal(existsSync(rep.manifestFile), true);
    const db2 = new DatabaseSync(dbPath);
    db2.exec('DROP TRIGGER fail_rollback');
    db2.close();
    const rb = run(PACKAGE, ...args, '--rollback', rep.manifestFile);
    assert.equal(rb.ok, true, rb.err + rb.out);
    assert.match(rb.out, /restored moves: 2 , removed inserts: 2/);
    const base = makeEnvBase();
    assert.equal(photoState(dbPath), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-recovery-package: refuses move when photo is hidden', () => {
  const { dir, dbPath, publicDir, planPath } = makeEnv();
  try {
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = 1').run('manual');
    db.close();
    const before = photoState(dbPath);
    const r = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /hidden or disputed/);
    assert.equal(photoState(dbPath), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-recovery-package: stale package rejected for photo/car changes, inserts, deletes and file md5 change', () => {
  const mutations = [
    ['photo field', (db) => db.prepare("UPDATE photos SET caption='changed' WHERE id = 3").run()],
    ['photo hidden', (db) => db.prepare('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = 3').run('stale')],
    ['photo disputed', (db) => db.prepare('UPDATE photos SET disputed = 1 WHERE id = 3').run()],
    ['photo car_id', (db) => db.prepare("UPDATE photos SET car_id = 'car-d2-2' WHERE id = 3").run()],
    ['photo url', (db) => db.prepare("UPDATE photos SET url = '/images/changed.webp' WHERE id = 3").run()],
    ['car plate', (db) => db.prepare("UPDATE cars SET plate = 'ZZZ' WHERE id = ?").run(RED)],
    ['car registry_no', (db) => db.prepare("UPDATE cars SET registry_no = 'RE-0000-000' WHERE id = ?").run(RED)],
    ['car source_id', (db) => db.prepare("UPDATE cars SET source_id = 'other' WHERE id = 'car-d2-1'").run()],
    ['new photo', (db) => db.prepare("INSERT INTO photos (id, car_id, url) VALUES (77, ?, '/images/new.webp')").run(RED)],
    ['delete move photo', (db) => db.prepare('DELETE FROM photos WHERE id = 1').run()],
  ];
  for (const [name, mutate] of mutations) {
    const { dir, dbPath, publicDir, planPath } = makeEnv();
    try {
      const pkgPath = join(dir, 'pkg.json');
      const w = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--write-package', pkgPath);
      assert.equal(w.ok, true, name + ': ' + w.err + w.out);
      const db = new DatabaseSync(dbPath);
      mutate(db);
      db.close();
      const before = photoState(dbPath);
      const r = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--package', pkgPath, '--apply');
      assert.equal(r.ok, false, name + ' should be rejected');
      assert.match(r.err + r.out, /stale package|not found|mismatch|hidden or disputed|package mismatch/, name + ': ' + r.err + r.out);
      assert.equal(photoState(dbPath), before, name + ' must not change DB');
      assert.equal(existsSync(join(dir, 'backups')), false, name + ' must not create backup');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('apply-photo-recovery-package: manual package edit and changed orphan file content are rejected', () => {
  {
    const { dir, dbPath, publicDir, planPath } = makeEnv();
    try {
      const pkgPath = join(dir, 'pkg.json');
      run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--write-package', pkgPath);
      const saved = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const op = saved.operations.find(o => o.type === 'restore_orphan_photo' && o.file === '111-blog-1.jpg');
      op.car_id = 'car-d2-2'; // wrong card in manually edited package
      writeFileSync(pkgPath, JSON.stringify(saved, null, 2));
      const before = photoState(dbPath);
      const r = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--package', pkgPath, '--apply');
      assert.equal(r.ok, false);
      assert.match(r.err + r.out, /package mismatch/);
      assert.equal(photoState(dbPath), before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  {
    const { dir, dbPath, publicDir, planPath } = makeEnv();
    try {
      const pkgPath = join(dir, 'pkg.json');
      run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--write-package', pkgPath);
      writeFileSync(join(publicDir, 'images', 'drive2', '111-blog-1.jpg'), 'changed-file-content');
      const before = photoState(dbPath);
      const r = run(PACKAGE, '--db', dbPath, '--public', publicDir, '--plan', planPath, '--package', pkgPath, '--apply');
      assert.equal(r.ok, false);
      assert.match(r.err + r.out, /package mismatch/);
      assert.equal(photoState(dbPath), before);
      assert.equal(existsSync(join(dir, 'backups')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('apply-photo-recovery-package: tampered backup is rejected by rollback', () => {
  const { dir, dbPath, publicDir, planPath } = makeEnv();
  try {
    const args = ['--db', dbPath, '--public', publicDir, '--plan', planPath];
    const apply = run(PACKAGE, ...args, '--apply', '--report', join(dir, 'pkg.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    const rep = JSON.parse(readFileSync(join(dir, 'pkg.json'), 'utf8'));
    const mf = JSON.parse(readFileSync(rep.manifestFile, 'utf8'));
    writeFileSync(mf.backupFile, Buffer.concat([readFileSync(mf.backupFile), Buffer.from('x')]));
    const applied = photoState(dbPath);
    const rb = run(PACKAGE, ...args, '--rollback', rep.manifestFile);
    assert.equal(rb.ok, false);
    assert.match(rb.err + rb.out, /backup checksum mismatch/);
    assert.equal(photoState(dbPath), applied);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-recovery-package: --review restores only confirmed_correct orphans', () => {
  const { dir, dbPath, publicDir, planPath } = makeEnv();
  try {
    const review = {
      photos: [
        { url: '/images/drive2/111-blog-1.jpg', category: 'confirmed_correct', basis: 'test' },
        { url: '/images/drive2/222-blog-1.jpg', category: 'unresolved', basis: 'not a car photo' },
      ],
    };
    const reviewPath = join(dir, 'review.json');
    writeFileSync(reviewPath, JSON.stringify(review));
    const pkgPath = join(dir, 'confirmed-pkg.json');
    const args = ['--db', dbPath, '--public', publicDir, '--plan', planPath];
    const w = run(PACKAGE, ...args, '--review', reviewPath, '--write-package', pkgPath);
    assert.equal(w.ok, true, w.err + w.out);
    const saved = JSON.parse(readFileSync(pkgPath, 'utf8'));
    assert.equal(saved.summary.orphanInserts, 1);
    assert.equal(saved.summary.movesPending, 2);
    assert.ok(saved.skipped.some(s => s.reason === 'excluded_by_attribution_review'));
    const apply = run(PACKAGE, ...args, '--review', reviewPath, '--package', pkgPath, '--apply', '--report', join(dir, 'apply.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    assert.match(apply.out, /apply done. moves: 2 , inserted: 1/);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db.prepare('SELECT COUNT(*) c FROM photos').get().c, 4);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM photos WHERE url = '/images/drive2/222-blog-1.jpg'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM photos WHERE url = '/images/drive2/111-blog-1.jpg'").get().c, 1);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-attribution-fixes: move, repeat, rollback restores exact state', () => {
  const { dir, dbPath, publicDir } = makeEnv();
  try {
    const fixesPath = join(dir, 'fixes.json');
    writeFileSync(fixesPath, JSON.stringify({ batch: 'photo-attribution-fixes', moves: [
      { photo_id: 1, from_car: RED, to_car: BLUE, reason: 'test swap A', evidence: 'test evidence A' },
      { photo_id: 2, from_car: BLUE, to_car: RED, reason: 'test swap B', evidence: 'test evidence B' },
    ] }));
    const script = join(ROOT, 'scripts', 'apply-photo-attribution-fixes.mjs');
    const base = photoState(dbPath);
    const dry = run(script, '--db', dbPath, '--fixes', fixesPath);
    assert.equal(dry.ok, true, dry.err + dry.out);
    assert.match(dry.out, /DRY RUN: no changes made/);
    assert.equal(photoState(dbPath), base);
    const apply = run(script, '--db', dbPath, '--fixes', fixesPath, '--apply', '--report', join(dir, 'fix.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    assert.match(apply.out, /apply done. moved: 2/);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db.prepare('SELECT car_id FROM photos WHERE id = 1').get().car_id, BLUE);
    assert.equal(db.prepare('SELECT car_id FROM photos WHERE id = 2').get().car_id, RED);
    db.close();
    const repeat = run(script, '--db', dbPath, '--fixes', fixesPath, '--apply');
    assert.equal(repeat.ok, true, repeat.err + repeat.out);
    assert.match(repeat.out, /ALREADY APPLIED/);
    const rep = JSON.parse(readFileSync(join(dir, 'fix.json'), 'utf8'));
    const rb = run(script, '--db', dbPath, '--rollback', rep.manifestFile, '--report', join(dir, 'fix-rb.json'));
    assert.equal(rb.ok, true, rb.err + rb.out);
    assert.match(rb.out, /restored photos: 2/);
    assert.equal(photoState(dbPath), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-photo-attribution-fixes: unhide move and rollback restores hidden flag', () => {
  const { dir, dbPath } = makeEnv();
  try {
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = 1').run('old-reason');
    db.prepare('UPDATE photos SET disputed = 1, disputed_reason = ? WHERE id = 1').run('old-dispute');
    db.close();
    const base = photoState(dbPath);
    const fixesPath = join(dir, 'fixes-unhide.json');
    writeFileSync(fixesPath, JSON.stringify({ moves: [
      { photo_id: 1, from_car: RED, to_car: BLUE, unhide: true, reason: 'plate match', evidence: 'visual plate' },
    ] }));
    const script = join(ROOT, 'scripts', 'apply-photo-attribution-fixes.mjs');
    const apply = run(script, '--db', dbPath, '--fixes', fixesPath, '--apply', '--report', join(dir, 'fix-unhide.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    const check = new DatabaseSync(dbPath, { readOnly: true });
    const row = check.prepare('SELECT car_id, hidden, hidden_reason, disputed FROM photos WHERE id = 1').get();
    assert.equal(row.car_id, BLUE);
    assert.equal(row.hidden, 0);
    assert.equal(row.hidden_reason, null);
    assert.equal(row.disputed, 0);
    check.close();
    const rep = JSON.parse(readFileSync(join(dir, 'fix-unhide.json'), 'utf8'));
    const rb = run(script, '--db', dbPath, '--rollback', rep.manifestFile);
    assert.equal(rb.ok, true, rb.err + rb.out);
    assert.equal(photoState(dbPath), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unhide-confirmed-photos: apply, refuse disputed, rollback exact', () => {
  const { dir, dbPath } = makeEnv();
  try {
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = 1').run('wrongly hidden');
    db.prepare('UPDATE photos SET hidden = 1, disputed = 1 WHERE id = 2').run();
    db.close();
    const base = photoState(dbPath);
    const good = join(dir, 'unhide-good.json');
    writeFileSync(good, JSON.stringify({ unhides: [{ photo_id: 1, reason: 'plate matches card', evidence: 'visual' }] }));
    const bad = join(dir, 'unhide-bad.json');
    writeFileSync(bad, JSON.stringify({ unhides: [{ photo_id: 2, reason: 'disputed photo', evidence: 'none' }] }));
    const script = join(ROOT, 'scripts', 'unhide-confirmed-photos.mjs');
    const refuse = run(script, '--db', dbPath, '--fixes', bad, '--apply');
    assert.equal(refuse.ok, false);
    assert.match(refuse.err + refuse.out, /is disputed; refusing to unhide/);
    const dry = run(script, '--db', dbPath, '--fixes', good);
    assert.equal(dry.ok, true, dry.err + dry.out);
    assert.match(dry.out, /DRY RUN: no changes made/);
    assert.equal(photoState(dbPath), base);
    const apply = run(script, '--db', dbPath, '--fixes', good, '--apply', '--report', join(dir, 'unhide.json'));
    assert.equal(apply.ok, true, apply.err + apply.out);
    assert.match(apply.out, /apply done\. unhidden: 1/);
    const check = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(check.prepare('SELECT hidden FROM photos WHERE id = 1').get().hidden, 0);
    check.close();
    const rep = JSON.parse(readFileSync(join(dir, 'unhide.json'), 'utf8'));
    const rb = run(script, '--db', dbPath, '--rollback', rep.manifestFile);
    assert.equal(rb.ok, true, rb.err + rb.out);
    assert.match(rb.out, /restored hidden photos: 1/);
    assert.equal(photoState(dbPath), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
