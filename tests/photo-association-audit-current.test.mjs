import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const ROOT = new URL('..', import.meta.url).pathname;
const db = new DatabaseSync(ROOT + 'data/rekord-working.db', { readOnly: true });
const audit = JSON.parse(readFileSync(ROOT + 'docs/photo-association-audit.json', 'utf8'));

test('PA-PAIR current car IDs and registry numbers match the database', () => {
  const cases = audit.cases.filter((c) => c.id.startsWith('PA-PAIR-'));
  assert.ok(cases.length > 0);
  for (const c of cases) {
    const actualCars = [];
    const actualRegs = [];
    for (const pid of c.photo_ids) {
      const row = db.prepare(
        'SELECT p.car_id, c.registry_no FROM photos p LEFT JOIN cars c ON c.id = p.car_id WHERE p.id = ?'
      ).get(pid);
      actualCars.push(row ? row.car_id : null);
      actualRegs.push(row ? row.registry_no : null);
    }
    assert.deepEqual(c.current_car_ids, actualCars, c.id + ' current_car_ids are stale');
    assert.deepEqual(c.current_registry_nos, actualRegs, c.id + ' current_registry_nos are stale');
  }
});

test('PA-PAIR-006 is now correctly marked as same-card historical pair', () => {
  const c = audit.cases.find((x) => x.id === 'PA-PAIR-006');
  assert.ok(c);
  assert.equal(c.now_same_card, true);
  assert.deepEqual(c.current_car_ids, [c.current_car_ids[0], c.current_car_ids[0]]);
  assert.equal(c.current_registry_nos[0], c.current_registry_nos[1]);
});

// db closes when process exits