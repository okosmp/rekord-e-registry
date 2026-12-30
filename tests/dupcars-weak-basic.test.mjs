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

test('same weak attributes alone do not form a duplicate group', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dupcars-weak-basic-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO cars (id, registry_no, series, year, body, engine_label, color_name, city) VALUES ('a','RE-A','E1',1980,'Limousine','1.8','Rot','Berlin')").run();
  db.prepare("INSERT INTO cars (id, registry_no, series, year, body, engine_label, color_name, city) VALUES ('b','RE-B','E1',1980,'Limousine','1.8','Rot','Berlin')").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const dup = await import('../server/dupcars.mjs');
  const groups = dup.findDuplicateCandidates();
  assert.equal(groups.length, 0);

  rmSync(dir, { recursive: true, force: true });
});
