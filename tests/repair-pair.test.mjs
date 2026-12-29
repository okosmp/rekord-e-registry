import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, copyFileSync, readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const SCRIPT = join(ROOT, 'scripts', 'repair-pair-143-323.mjs');

const RED = 'c1ba98c4-1bf0-468b-8a32-93cee6da8cf2';
const BLUE = 'ad38b3aa-5b01-4952-8d7c-b93431a00626';
const PAIRS = [
  [40611, 41526], [40612, 41527], [40613, 41522], [40614, 41523],
  [40615, 41528], [40616, 41525], [40617, 41524], [40618, 41529],
];

function createBaseDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE cars (id TEXT PRIMARY KEY, registry_no TEXT);
    CREATE TABLE photos (id INTEGER PRIMARY KEY, car_id TEXT, url TEXT, phash TEXT,
      hidden INTEGER NOT NULL DEFAULT 0, hidden_reason TEXT,
      disputed INTEGER NOT NULL DEFAULT 0, disputed_reason TEXT, disputed_at TEXT,
      created_at TEXT);
    CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, car_id TEXT,
      registry_no TEXT, action TEXT, field TEXT, old_value TEXT, new_value TEXT,
      note TEXT, batch_id TEXT, reverted INTEGER NOT NULL DEFAULT 0);
  `);
  const ts = new Date().toISOString();
  db.prepare('INSERT INTO cars (id, registry_no) VALUES (?, ?)').run(RED, 'RE-1984-143');
  db.prepare('INSERT INTO cars (id, registry_no) VALUES (?, ?)').run(BLUE, 'RE-1984-323');
  for (let i = 0; i < PAIRS.length; i++) {
    const [a, b] = PAIRS[i];
    const phash = String(i + 1).padStart(16, '0');
    for (const pid of [a, b]) {
      const car = pid < 41000 ? RED : BLUE;
      db.prepare('INSERT INTO photos (id, car_id, url, phash, hidden, disputed, created_at) VALUES (?,?,?,?,0,0,?)')
        .run(pid, car, 'http://example/' + pid, phash, ts);
    }
  }
  db.close();
}

const BASE_DIR = mkdtempSync(join(tmpdir(), 'pair-base-'));
const BASE_DB = join(BASE_DIR, 'rekord.db');
createBaseDb(BASE_DB);

const IDS = [40611,40612,40613,40614,40615,40616,40617,40618,41522,41523,41524,41525,41526,41527,41528,41529];
const HIDE_IDS = [40613,40614,41526,41527];
const DISPUTE_IDS = [40615,40616,40617,40618,41524,41525,41528,41529];

function makeTmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'pair-repair-'));
  const dbPath = join(dir, 'rekord.db');
  copyFileSync(BASE_DB, dbPath);
  // Also copy WAL/SHM if any (before.db is a plain copy, no wal)
  return { dir, dbPath };
}

function runScript(dbPath, ...flags) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, '--db', dbPath, ...flags], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, out, err: '' };
  } catch (e) {
    return { ok: false, out: e.stdout || '', err: e.stderr || '', code: e.status };
  }
}

function readPhotos(dbPath) {
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare(`SELECT id, car_id, hidden, hidden_reason, disputed, disputed_reason, disputed_at
    FROM photos WHERE id IN (${IDS.join(',')}) ORDER BY id`).all();
  db.close();
  return rows;
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

test('dry-run makes no DB changes', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const before = readPhotos(dbPath);
    const r = runScript(dbPath);
    assert.equal(r.ok, true, r.err || r.out);
    assert.match(r.out, /DRY RUN/);
    const after = readPhotos(dbPath);
    assert.deepEqual(after, before);
  } finally {
    cleanup(dir);
  }
});

test('apply hides/disputes expected photos and saves originals', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, true, r.err || r.out);
    assert.match(r.out, /apply done/);
    const rows = readPhotos(dbPath);
    for (const row of rows) {
      if (HIDE_IDS.includes(row.id)) {
        assert.equal(row.hidden, 1, `photo ${row.id} should be hidden`);
        assert.match(String(row.hidden_reason), /pair-recovery-20261229/);
        assert.equal(row.disputed, 0);
      } else if (DISPUTE_IDS.includes(row.id)) {
        assert.equal(row.disputed, 1, `photo ${row.id} should be disputed`);
        assert.match(String(row.disputed_reason), /pair-recovery-20261229/);
        assert.equal(row.hidden, 0);
      } else {
        assert.equal(row.hidden, 0);
        assert.equal(row.disputed, 0);
      }
    }
    // originals file saved
  } finally {
    cleanup(dir);
  }
});

test('apply saves originals json', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, true, r.err || r.out);
    const backups = join(dir, 'backups');
    const files = readdirSync(backups).filter(f => f.endsWith('-originals.json'));
    assert.equal(files.length, 1);
    const originals = JSON.parse(readFileSync(join(backups, files[0]), 'utf8'));
    assert.equal(originals.version, 1);
    assert.equal(originals.batch, 'pair-recovery-20261229');
    assert.equal(originals.dbPath, dbPath);
    assert.equal(originals.originals.length, 12);
    for (const o of originals.originals) {
      assert.equal(o.hidden, 0);
      assert.equal(o.disputed, 0);
      assert.equal(o.hidden_reason, null);
      assert.equal(o.disputed_reason, null);
      assert.equal(o.disputed_at, null);
    }
  } finally {
    cleanup(dir);
  }
});

test('second apply is rejected (already applied)', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const r2 = runScript(dbPath, '--apply');
    assert.equal(r2.ok, false);
    assert.match(r2.err + r2.out, /already applied/);
  } finally {
    cleanup(dir);
  }
});

test('apply is rejected if a photo is already hidden', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    // pre-hide one photo with different reason
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET hidden = 1, hidden_reason = ? WHERE id = ?').run('manual', 40613);
    db.close();
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /already hidden: 40613/);
  } finally {
    cleanup(dir);
  }
});

test('apply is rejected if a photo is already disputed', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET disputed = 1, disputed_reason = ?, disputed_at = ? WHERE id = ?')
      .run('manual', '2026-01-01T00:00:00Z', 40615);
    db.close();
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /already disputed: 40615/);
  } finally {
    cleanup(dir);
  }
});

test('rollback restores original values', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const before = readPhotos(dbPath);
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, true, r2.err || r2.out);
    assert.match(r2.out, /rollback done/);
    const after = readPhotos(dbPath);
    assert.deepEqual(after, before);
  } finally {
    cleanup(dir);
  }
});

test('rollback restores non-zero original values', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    // Set a non-default original value for a disputed photo
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET disputed = 0, disputed_reason = ?, disputed_at = ? WHERE id = ?')
      .run('old-reason', '2025-01-01T00:00:00Z', 40615);
    // And for a hidden photo set a previous hidden reason (but hidden=0 means not hidden; test hidden original)
    // better: make 41524 have a pre-existing disputed_reason but disputed=0 is impossible by semantics,
    // but we can test with disputed=0 + reason leftover: script should restore exact originals.
    // More realistic: photo 40615 was disputed=0, reason='old', at='2025...' (dirty leftover) - restore must bring it back.
    db.close();

    const before = readPhotos(dbPath);
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, true, r2.err || r2.out);
    const after = readPhotos(dbPath);
    assert.deepEqual(after, before);
    const row = after.find(r => r.id === 40615);
    assert.equal(row.disputed, 0);
    assert.equal(row.disputed_reason, 'old-reason');
    assert.equal(row.disputed_at, '2025-01-01T00:00:00Z');
  } finally {
    cleanup(dir);
  }
});

test('wrong binding is rejected (photo in unexpected car)', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const db = new DatabaseSync(dbPath);
    // Move photo 40613 to the blue car (wrong binding)
    db.prepare('UPDATE photos SET car_id = ? WHERE id = ?').run('ad38b3aa-5b01-4952-8d7c-b93431a00626', 40613);
    db.close();
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /wrong binding: photo 40613/);
  } finally {
    cleanup(dir);
  }
});

test('wrong twin binding is rejected', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const db = new DatabaseSync(dbPath);
    // Move twin 41522 to red car (wrong binding)
    db.prepare('UPDATE photos SET car_id = ? WHERE id = ?').run('c1ba98c4-1bf0-468b-8a32-93cee6da8cf2', 41522);
    db.close();
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /wrong binding: twin photo 41522/);
  } finally {
    cleanup(dir);
  }
});

test('apply rolls back all changes when an error occurs mid-transaction', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TRIGGER fail_hide BEFORE UPDATE ON photos WHEN NEW.id = 41527 BEGIN SELECT RAISE(ABORT, 'boom'); END;");
    db.close();
    const before = readPhotos(dbPath);
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /boom/);
    const after = readPhotos(dbPath);
    assert.deepEqual(after, before);
  } finally {
    cleanup(dir);
  }
});


test('rollback works after photo bindings and pHashes change', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const before = readPhotos(dbPath);
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE photos SET car_id = ?, phash = ? WHERE id = ?').run(BLUE, 'ffffffffffffffff', 40615);
    db.close();
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, true, r2.err || r2.out);
    const after = readPhotos(dbPath);
    const expected = before.map(row => row.id === 40615 ? { __proto__: null, ...row, car_id: BLUE } : row);
    assert.deepEqual(after, expected);
  } finally { cleanup(dir); }
});

test('rollback refuses when a target row is missing and changes nothing else', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const db = new DatabaseSync(dbPath);
    db.prepare('DELETE FROM photos WHERE id = ?').run(40615);
    db.close();
    const before = readPhotos(dbPath);
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, false);
    assert.match(r2.err + r2.out, /target photo rows are missing/);
    assert.deepEqual(readPhotos(dbPath), before);
  } finally { cleanup(dir); }
});

test('rollback refuses without a matching manifest', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r = runScript(dbPath, '--rollback');
    assert.equal(r.ok, false);
    assert.match(r.err + r.out, /exactly one valid originals manifest/);
  } finally { cleanup(dir); }
});

test('rollback refuses a manifest from another database path', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const backups = join(dir, 'backups');
    const manifestFile = readdirSync(backups).find(f => f.endsWith('-originals.json'));
    const manifestPath = join(backups, manifestFile);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dbPath = dbPath + '.other';
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, false);
    assert.match(r2.err + r2.out, /exactly one valid originals manifest/);
  } finally { cleanup(dir); }
});

test('dry-run creates no files or backups', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const beforeFiles = existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : [];
    const r = runScript(dbPath);
    assert.equal(r.ok, true, r.err || r.out);
    const afterFiles = existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : [];
    assert.deepEqual(afterFiles, beforeFiles);
  } finally { cleanup(dir); }
});

test('apply fails when backup directory cannot be created', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    writeFileSync(join(dir, 'backups'), 'blocker');
    const before = readPhotos(dbPath);
    const r = runScript(dbPath, '--apply');
    assert.equal(r.ok, false);
    const after = readPhotos(dbPath);
    assert.deepEqual(after, before);
  } finally { cleanup(dir); }
});

test('rollback refuses a corrupted manifest', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const backups = join(dir, 'backups');
    const manifestFile = readdirSync(backups).find(f => f.endsWith('-originals.json'));
    writeFileSync(join(backups, manifestFile), '{not json');
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, false);
    assert.match(r2.err + r2.out, /exactly one valid originals manifest/);
  } finally { cleanup(dir); }
});

test('rollback refuses a manifest with a wrong id set', () => {
  const { dir, dbPath } = makeTmpDb();
  try {
    const r1 = runScript(dbPath, '--apply');
    assert.equal(r1.ok, true, r1.err || r1.out);
    const backups = join(dir, 'backups');
    const manifestFile = readdirSync(backups).find(f => f.endsWith('-originals.json'));
    const manifestPath = join(backups, manifestFile);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.originals[0].id = 99999;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const r2 = runScript(dbPath, '--rollback');
    assert.equal(r2.ok, false);
    assert.match(r2.err + r2.out, /target ID set mismatch|invalid originals manifest/);
  } finally { cleanup(dir); }
});