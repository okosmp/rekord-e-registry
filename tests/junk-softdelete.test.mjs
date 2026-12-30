import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

test('confirmJunk hides photo without deleting row; restoreHidden restores it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-soft-'));
  const dbPath = join(dir, 'rekord-working.db');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE cars (id TEXT PRIMARY KEY, registry_no TEXT, year INTEGER, series TEXT, body TEXT, source TEXT, source_id TEXT);
    CREATE TABLE photos (
      id INTEGER PRIMARY KEY, car_id TEXT, url TEXT, year INTEGER, caption TEXT, kind TEXT,
      position INTEGER, created_at TEXT, phash TEXT, dhash TEXT, color_hash TEXT, orb_count INTEGER,
      disputed INTEGER DEFAULT 0, disputed_reason TEXT, disputed_at TEXT, angle TEXT, angle_conf REAL,
      photo_type TEXT, photo_type_conf REAL, attr_source TEXT, hidden INTEGER DEFAULT 0, hidden_reason TEXT
    );
    CREATE TABLE photo_labels (
      id INTEGER PRIMARY KEY AUTOINCREMENT, photo_id INTEGER, car_id TEXT, registry_no TEXT, url TEXT, phash TEXT, label TEXT, source TEXT, reason TEXT, created_at TEXT
    );
    CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, car_id TEXT, registry_no TEXT, action TEXT, field TEXT, old_value TEXT, new_value TEXT, note TEXT, reverted INTEGER DEFAULT 0, batch_id TEXT);
  `);
  db.prepare("INSERT INTO cars (id, registry_no) VALUES ('c1', 'RE-TEST-1')").run();
  db.prepare("INSERT INTO photos (id, car_id, url, disputed, hidden) VALUES (1, 'c1', '/img/1.jpg', 1, 0)").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const { confirmJunk, restoreHidden } = await import('../server/junk.mjs');

  const r1 = confirmJunk([1]);
  assert.equal(r1.hidden, 1);
  assert.equal(r1.skipped, 0);

  const db2 = new DatabaseSync(dbPath);
  const row = db2.prepare('SELECT id, hidden, hidden_reason, disputed FROM photos WHERE id=1').get();
  assert.equal(row.id, 1);
  assert.equal(row.hidden, 1);
  assert.equal(row.disputed, 0);
  const label = db2.prepare("SELECT label, source FROM photo_labels WHERE url='/img/1.jpg'").get();
  assert.equal(label.label, 'junk');
  assert.equal(label.source, 'user');
  db2.close();

  const r2 = restoreHidden([1]);
  assert.equal(r2.restored, 1);

  const db3 = new DatabaseSync(dbPath);
  const row2 = db3.prepare('SELECT hidden, hidden_reason FROM photos WHERE id=1').get();
  assert.equal(row2.hidden, 0);
  assert.equal(row2.hidden_reason, null);
  db3.close();

  rmSync(dir, { recursive: true, force: true });
});