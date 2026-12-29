import { join } from 'node:path';
import { ROOT } from '../db.mjs';
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fetchPhotoBuffer } from './color.mjs';

const SCRIPT = join(ROOT, 'scripts', 'predict-series.py');

function runLocalScript(filePath) {
  try {
    const out = execFileSync('python3', [SCRIPT, filePath], {
      timeout: 60000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const word = (out || '').trim();
    return word || 'неизвестно';
  } catch (e) {
    return 'неизвестно';
  }
}

export async function recognizeSeriesLocal(buffer, mime) {
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : mime === 'image/gif' ? '.gif' : '.jpg';
  const dir = mkdtempSync(join(tmpdir(), 'rekord-series-'));
  const filePath = join(dir, 'photo' + ext);
  writeFileSync(filePath, buffer);
  try {
    return runLocalScript(filePath);
  } finally {
    try { unlinkSync(filePath); } catch {}
  }
}

export async function recognizeSeriesByUrlLocal(url) {
  const { buffer, mime } = await fetchPhotoBuffer(url);
  return recognizeSeriesLocal(buffer, mime);
}