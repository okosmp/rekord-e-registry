import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  db.close();
  return dbPath;
}

test('unified queue marks model candidates as disputed with candidate 0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-unified-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (1, 'c1', '/img/1.jpg', 0, 0)").run();
  db.close();

  writeFileSync(join(dir, 'junk-candidates.json'), JSON.stringify({
    candidates: [{ id: 1, prob: 0.9 }],
    uncertain: [],
  }));

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const junk = await import('../server/junk.mjs');
  const items = junk.listDisputed();
  assert.ok(items.some((p) => p.id === 1));
  const it = items.find((p) => p.id === 1);
  assert.equal(it.candidate, 0);
  assert.ok(it.reason && !it.reason.toLowerCase().includes('рекомендация модели'));
  assert.ok(it.reason.toLowerCase().includes('подозрительные признаки') || it.reason.toLowerCase().includes('причину'));

  rmSync(dir, { recursive: true, force: true });
});
