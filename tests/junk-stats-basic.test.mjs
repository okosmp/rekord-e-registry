import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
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
  db.prepare("INSERT INTO cars (id, registry_no) VALUES ('c1', 'RE-TEST-1')").run();
  db.prepare("INSERT INTO photos (id, car_id, url) VALUES (1, 'c1', '/img/1.jpg')").run();
  db.prepare("INSERT INTO photos (id, car_id, url) VALUES (2, 'c1', '/img/2.jpg')").run();
  db.close();
  return dbPath;
}

test('labelStats counts unique junk and keep without double counting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-stats-basic-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO photo_labels (photo_id, url, label, source, created_at) VALUES (1, '/img/1.jpg', 'junk', 'user', '2026-01-01')").run();
  db.prepare("INSERT INTO photo_labels (photo_id, url, label, source, created_at) VALUES (1, '/img/1.jpg', 'keep', 'user', '2026-01-02')").run();
  db.prepare("INSERT INTO photo_labels (photo_id, url, label, source, created_at) VALUES (2, '/img/2.jpg', 'junk', 'user', '2026-01-03')").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const junk = await import('../server/junk.mjs');
  const stats = junk.labelStats();
  assert.equal(stats.junk, 1);
  assert.equal(stats.keep, 1);
  assert.equal(stats.total, 2);

  rmSync(dir, { recursive: true, force: true });
});
