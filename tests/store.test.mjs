import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'rekord-test-'));
process.env.REKORD_DATA_DIR = dir;

const { applyRecord, drive2UrlVariants } = await import('../server/store.mjs');
const { all, get } = await import('../server/db.mjs');

test('drive2UrlVariants handles host switch and strips trailing slash via caller', () => {
  const v = drive2UrlVariants('https://www.drive2.ru/r/opel/rekord/123/');
  assert.ok(v.includes('https://www.drive2.ru/r/opel/rekord/123/'));
  assert.ok(v.includes('https://www.drive2.com/r/opel/rekord/123/'));
  // dead /rekord/NNN variant must not appear
  assert.ok(!v.includes('/rekord/123'));
});

test('applyRecord dry-run does not change DB', () => {
  const before = get('SELECT COUNT(*) AS n FROM cars').n;
  const r = applyRecord({ year: 1984, body: 'седан', series: 'E', source: 'test' }, { dryRun: true });
  assert.equal(r.action, 'created');
  const after = get('SELECT COUNT(*) AS n FROM cars').n;
  assert.equal(before, after);
});

test('applyRecord creates a car without SQL column mismatch', () => {
  const r = applyRecord({ year: 1984, body: 'седан', series: 'E', source: 'test', color_name: 'красный' }, { dryRun: false });
  assert.equal(r.action, 'created');
  assert.ok(r.id);
  const row = get('SELECT * FROM cars WHERE id = ?', [r.id]);
  assert.equal(row.year, 1984);
  assert.equal(row.body, 'седан');
});

test('applyRecord does not merge by weak signals (owner/year/engine/city)', () => {
  // create first car
  const r1 = applyRecord({ year: 1984, body: 'седан', series: 'E', source: 'a', owner: 'Ivan', engine_label: '1.8', city: 'Москва', color_name: 'красный' }, { dryRun: false });
  // second with same weak signals but different source_url should create new
  const r2 = applyRecord({ year: 1984, body: 'седан', series: 'E', source: 'b', owner: 'Ivan', engine_label: '1.8', city: 'Москва', color_name: 'красный' }, { dryRun: false });
  assert.equal(r2.action, 'created');
  assert.notEqual(r1.id, r2.id);
});

test('cleanup', () => {
  rmSync(dir, { recursive: true, force: true });
});
