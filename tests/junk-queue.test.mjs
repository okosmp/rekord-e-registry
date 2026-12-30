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
  db.prepare("INSERT INTO cars (id, registry_no) VALUES ('c1', 'RE-TEST-1')").run();
  db.close();
  return dbPath;
}

test('candidate queue excludes unavailable photos with reasons', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-queue-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (1, 'c1', '/img/1.jpg', 0, 0)").run();
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (2, 'c1', '/img/2.jpg', 1, 0)").run();
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (3, 'c1', '/img/3.jpg', 0, 1)").run();
  db.prepare("INSERT INTO photos (id, car_id, url, hidden, disputed) VALUES (4, 'c1', '/img/4.jpg', 0, 0)").run();
  db.prepare("INSERT INTO photo_labels (photo_id, url, label, source, created_at) VALUES (4, '/img/4.jpg', 'keep', 'user', '2026-01-01')").run();
  db.close();

  writeFileSync(join(dir, 'junk-candidates.json'), JSON.stringify({
    candidates: [{ id: 1, prob: 0.9 }, { id: 2, prob: 0.8 }, { id: 3, prob: 0.75 }],
    uncertain: [{ id: 4, prob: 0.5 }, { id: 999, prob: 0.4 }],
  }));

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const junk = await import('../server/junk.mjs');
  const stats = junk.disputedCandidateStats();
  assert.equal(stats.formed, 5);
  assert.equal(stats.available, 1);
  assert.equal(stats.excluded.length, 4);

  const byId = new Map(stats.excluded.map((x) => [x.id, x.reason]));
  assert.equal(byId.get(2), 'hidden=1');
  assert.equal(byId.get(3), 'disputed=1');
  assert.equal(byId.get(4), 'имеется человеческая метка');
  assert.equal(byId.get(999), 'запись отсутствует в БД');

  const items = junk.listDisputed();
  const candidateItems = items.filter((p) => p.candidate);
  assert.equal(candidateItems.length, 1);
  assert.equal(candidateItems[0].id, 1);

  rmSync(dir, { recursive: true, force: true });
});

