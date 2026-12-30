import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const ROOT = new URL('..', import.meta.url).pathname;
const db = new DatabaseSync(ROOT + 'data/rekord-working.db', { readOnly: true });
const audit = JSON.parse(readFileSync(ROOT + 'docs/photo-association-audit.json', 'utf8'));

function dbPhoto(photoId) {
  return db.prepare(
    'SELECT p.id, p.car_id, c.registry_no FROM photos p LEFT JOIN cars c ON c.id = p.car_id WHERE p.id = ?'
  ).get(photoId) || null;
}

function expectedSameCard(pair) {
  if (!Array.isArray(pair.photo_ids) || pair.photo_ids.length !== 2) return false;
  const rows = pair.photo_ids.map(dbPhoto);
  if (rows.some((row) => !row || !row.car_id)) return false;
  return rows[0].car_id === rows[1].car_id;
}

test('PA-PAIR current car IDs and registry numbers match the database', () => {
  const pairs = audit.cases.filter((c) => c.id.startsWith('PA-PAIR-'));
  assert.ok(pairs.length > 0);

  for (const pair of pairs) {
    const actualCars = pair.photo_ids.map((id) => {
      const row = dbPhoto(id);
      return row ? row.car_id : null;
    });
    const actualRegs = pair.photo_ids.map((id) => {
      const row = dbPhoto(id);
      return row ? row.registry_no : null;
    });

    assert.deepEqual(pair.current_car_ids, actualCars, pair.id + ' has stale current_car_ids');
    assert.deepEqual(pair.current_registry_nos, actualRegs, pair.id + ' has stale current_registry_nos');
  }
});

test('PA-PAIR now_same_card follows the database rule', () => {
  const pairs = audit.cases.filter((c) => c.id.startsWith('PA-PAIR-'));

  for (const pair of pairs) {
    assert.equal(
      pair.now_same_card,
      expectedSameCard(pair),
      pair.id + ' has incorrect now_same_card'
    );
  }
});

test('PA-PAIR-006, PA-PAIR-010 and PA-PAIR-011 are same-card pairs', () => {
  for (const id of ['PA-PAIR-006', 'PA-PAIR-010', 'PA-PAIR-011']) {
    const pair = audit.cases.find((c) => c.id === id);
    assert.ok(pair, id + ' is missing');
    assert.equal(pair.now_same_card, true, id + ' should be same-card');
  }
});

test('PA-PAIR-001 is not same-card because photo 6924 is missing', () => {
  const pair = audit.cases.find((c) => c.id === 'PA-PAIR-001');
  assert.ok(pair, 'PA-PAIR-001 is missing');
  assert.equal(pair.photo_ids[0], 6924);
  assert.equal(dbPhoto(6924), null, 'photo 6924 must be absent from the database');
  assert.equal(pair.current_car_ids[0], null);
  assert.equal(pair.current_registry_nos[0], null);
  assert.equal(pair.now_same_card, false);
});

test('aggregate same-card count matches a fresh database calculation', () => {
  const pairs = audit.cases.filter((c) => c.id.startsWith('PA-PAIR-'));
  const actualCount = pairs.filter(expectedSameCard).length;
  const reportedCount = pairs.filter((pair) => pair.now_same_card === true).length;

  assert.equal(reportedCount, actualCount);
  assert.equal(reportedCount, 3);
});

test('historical fields are preserved for PA-PAIR records', () => {
  const pairs = audit.cases.filter((c) => c.id.startsWith('PA-PAIR-'));
  for (const pair of pairs) {
    assert.equal(Array.isArray(pair.historical_car_ids), true);
    assert.equal(Array.isArray(pair.historical_registry_nos), true);
    assert.equal(pair.historical_car_ids.length, 2);
    assert.equal(pair.historical_registry_nos.length, 2);
  }
});