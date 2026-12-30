import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

function makeDb(dir) {
  const dbPath = join(dir, 'rekord-working.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE cars (id TEXT PRIMARY KEY, registry_no TEXT, year INTEGER, series TEXT, body TEXT, source TEXT, source_id TEXT, plate TEXT, city TEXT, country TEXT);
    CREATE TABLE photos (
      id INTEGER PRIMARY KEY, car_id TEXT, url TEXT, year INTEGER, caption TEXT, kind TEXT,
      position INTEGER, created_at TEXT, phash TEXT, disputed INTEGER DEFAULT 0,
      disputed_reason TEXT, disputed_at TEXT, attr_source TEXT, hidden INTEGER DEFAULT 0, hidden_reason TEXT
    );
    CREATE TABLE photo_labels (
      id INTEGER PRIMARY KEY AUTOINCREMENT, photo_id INTEGER, car_id TEXT, registry_no TEXT, url TEXT, phash TEXT, label TEXT, source TEXT, reason TEXT, created_at TEXT
    );
  `);
  db.prepare("INSERT INTO cars (id, registry_no, year, series, body) VALUES ('c1', 'RE-TEST-1', 1980, 'E1', 'sedan4')").run();
  db.close();
  return dbPath;
}

test('restorePhotos records restored, skipped and persistent journal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-restore-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (1, 'c1', '/img/1.jpg', 0, 1)").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const junk = await import('../server/junk.mjs');

  const r = junk.restorePhotos([1, 2, 999], 'тест восстановления');
  assert.equal(r.restored, 1);
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.skippedIds, [2, 999]);
  assert.ok(r.ts);

  const logPath = join(dir, 'photo-review-actions.jsonl');
  assert.equal(existsSync(logPath), true);
  const lines = readFileSync(logPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.action, 'restore');
  assert.equal(entry.restored, 1);
  assert.equal(entry.skipped, 2);
  assert.deepEqual(entry.skippedIds, [2, 999]);
  assert.ok(entry.ts);

  const stats = junk.manualActionStats();
  assert.equal(stats.restored, 1);
  assert.equal(stats.hidden, 0);

  const db2 = new DatabaseSync(dbPath);
  const row = db2.prepare('SELECT hidden, disputed, hidden_reason, disputed_reason FROM photos WHERE id = 1').get();
  assert.equal(row.hidden, 0);
  assert.equal(row.disputed, 0);
  assert.equal(row.hidden_reason, null);
  assert.equal(row.disputed_reason, null);
  db2.close();

  rmSync(dir, { recursive: true, force: true });
});

