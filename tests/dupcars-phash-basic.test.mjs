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
    CREATE TABLE cars (id TEXT PRIMARY KEY, registry_no TEXT UNIQUE NOT NULL, series TEXT NOT NULL, year INTEGER NOT NULL, build_date TEXT, body TEXT NOT NULL, source TEXT, source_id TEXT, plate TEXT, city TEXT, country TEXT, engine_label TEXT, color_name TEXT, color_simple TEXT, owner TEXT, source_url TEXT, vin TEXT);
    CREATE TABLE photos (id INTEGER PRIMARY KEY, car_id TEXT, url TEXT, year INTEGER, caption TEXT, kind TEXT, position INTEGER, created_at TEXT, phash TEXT, disputed INTEGER DEFAULT 0, disputed_reason TEXT, disputed_at TEXT, attr_source TEXT, hidden INTEGER DEFAULT 0, hidden_reason TEXT);
    CREATE TABLE duplicate_dismissals (a TEXT, b TEXT);
  `);
  db.close();
  return dbPath;
}

test('pHash alone without context does not form a group', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dupcars-phash-basic-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO cars (id, registry_no, series, year, body, city) VALUES ('a','RE-A','E1',1980,'Limousine','Berlin')").run();
  db.prepare("INSERT INTO cars (id, registry_no, series, year, body, city) VALUES ('b','RE-B','E1',1982,'Limousine','Paris')").run();
  db.prepare("INSERT INTO photos (car_id, url, phash) VALUES ('a','/img/a.jpg','0000000000000000')").run();
  db.prepare("INSERT INTO photos (car_id, url, phash) VALUES ('b','/img/b.jpg','0000000000000000')").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const dup = await import('../server/dupcars.mjs');
  const groups = dup.findDuplicateCandidates();
  assert.equal(groups.length, 0);

  rmSync(dir, { recursive: true, force: true });
});
