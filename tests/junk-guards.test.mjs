import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = process.cwd();

function runPy(script, env) {
  return spawnSync('python3', [script], { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' });
}

test('relabel.py refuses production DB by default', () => {
  const r = runPy('scratchpad/relabel.py', { REKORD_DB_PATH: 'data/rekord.db' });
  assert.notEqual(r.status, 0, 'expected non-zero exit');
  assert.match((r.stderr || '') + (r.stdout || ''), /ОТКАЗ|production|rekord\.db/);
});

test('junklab.py refuses production DB by default', () => {
  const r = runPy('scratchpad/junklab.py', { REKORD_DB_PATH: 'data/rekord.db' });
  assert.notEqual(r.status, 0, 'expected non-zero exit');
  assert.match((r.stderr || '') + (r.stdout || ''), /ОТКАЗ|production|rekord\.db/);
});

test('recheck_clip.py refuses production DB by default', () => {
  const r = runPy('scratchpad/recheck_clip.py', { REKORD_DB_PATH: 'data/rekord.db' });
  assert.notEqual(r.status, 0, 'expected non-zero exit');
  assert.match((r.stderr || '') + (r.stdout || ''), /ОТКАЗ|production|rekord\.db/);
});