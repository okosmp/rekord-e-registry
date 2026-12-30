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

test('confirmJunk journals hidden photos separately from restore', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-hide-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (1, 'c1', '/img/1.jpg', 0, 1)").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const junk = await import('../server/junk.mjs');

  const r = junk.confirmJunk([1, 2], 'тест скрытия');
  assert.equal(r.hidden, 1);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.skippedIds, [2]);

  const logPath = join(dir, 'photo-review-actions.jsonl');
  const entry = JSON.parse(readFileSync(logPath, 'utf8').trim());
  assert.equal(entry.action, 'hide');
  assert.equal(entry.hidden, 1);
  assert.equal(entry.skipped, 1);

  const stats = junk.manualActionStats();
  assert.equal(stats.restored, 0);
  assert.equal(stats.hidden, 1);

  rmSync(dir, { recursive: true, force: true });
});