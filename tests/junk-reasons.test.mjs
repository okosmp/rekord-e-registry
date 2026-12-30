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

test('reason fallback and preservation on markDisputed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'junk-reasons-'));
  const dbPath = makeDb(dir);
  const db = new DatabaseSync(dbPath);
  db.prepare("INSERT INTO photos (id, car_id, url, disputed, disputed_reason) VALUES (1, 'c1', '/img/1.jpg', 1, NULL)").run();
  db.prepare("INSERT INTO photos (id, car_id, url, disputed, disputed_reason) VALUES (2, 'c1', '/img/2.jpg', 1, 'OCR номер не совпадает с карточкой')").run();
  db.close();

  process.env.REKORD_DB_PATH = dbPath;
  process.env.REKORD_DATA_DIR = dir;
  const junk = await import('../server/junk.mjs');

  const items = junk.listDisputed();
  const p1 = items.find((p) => p.id === 1);
  assert.equal(p1.reason, 'Причина ранее не зафиксирована');

  // generic reason must not overwrite detailed one
  junk.markDisputed([2], 'Спорное фото: проверяет пользователь');
  const db2 = new DatabaseSync(dbPath);
  const r2 = db2.prepare('SELECT disputed_reason FROM photos WHERE id = 2').get();
  assert.equal(r2.disputed_reason, 'OCR номер не совпадает с карточкой');

  // new specific reason appended
  junk.markDisputed([2], 'Повторяющийся URL в карточке RE-TEST-2');
  const r3 = db2.prepare('SELECT disputed_reason FROM photos WHERE id = 2').get();
  assert.ok(r3.disputed_reason.includes('OCR номер не совпадает с карточкой'));
  assert.ok(r3.disputed_reason.includes('Повторяющийся URL в карточке RE-TEST-2'));

  rmSync(dir, { recursive: true, force: true });
});

