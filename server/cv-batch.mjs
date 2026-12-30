#!/usr/bin/env node
// CV-признаки фотографий для поиска дубликатов и похожих снимков.
//
//   node server/cv-batch.mjs                 # по одному главному фото каждой машины
//   node server/cv-batch.mjs --per-car=3     # до трёх фото на машину
//   node server/cv-batch.mjs --limit=200     # только первые 200 фото
//   node server/cv-batch.mjs --dry           # посчитать, но не записывать

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all, run } from './db.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
};

const perCar = Math.max(1, value('per-car', 1));
const limit = value('limit', 0);
const remoteLimit = value('remote-limit', 2000);
const dry = flag('dry');
const TMP = '/tmp/cv';
const CHUNK = 100;

const log = (msg) => console.log(`[${new Date(Date.now() + 3*3600000).toISOString().slice(11, 19)}] ${msg}`);

function photoPath(url) {
  if (!url || !url.startsWith('/images/')) return null;
  const file = join(ROOT, 'public', url);
  return existsSync(file) ? file : null;
}

function pickPhotos() {
  const rows = all(
    `SELECT p.id, p.car_id, p.url, p.dhash
       FROM photos p JOIN cars c ON c.id = p.car_id
      ORDER BY (c.plate IS NULL OR trim(c.plate) = '') DESC, p.car_id, p.position, p.id`,
  );
  const perCarCount = new Map();
  const picked = [];
  for (const row of rows) {
    if (row.dhash) continue;
    const seen = perCarCount.get(row.car_id) || 0;
    if (seen >= perCar) continue;
    const file = photoPath(row.url);
    const remote = !file && /^https?:/.test(row.url);
    if (!file && !remote) continue;
    perCarCount.set(row.car_id, seen + 1);
    picked.push({ id: row.id, path: file, url: remote ? row.url : null });
    if (limit > 0 && picked.length >= limit) break;
  }
  return picked;
}

async function downloadRemote(item) {
  if (!item.url) return null;
  try {
    const res = await fetch(item.url, {
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 2000 || buf.length > 12 * 1024 * 1024) return null;
    const file = join(TMP, `remote-${item.id}.img`);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, buf);
    return file;
  } catch {
    return null;
  }
}

function hashChunk(items) {
  mkdirSync(TMP, { recursive: true });
  const input = join(TMP, `in-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(input, JSON.stringify(items));
  const res = spawnSync('python3', [join(ROOT, 'scripts', 'cv_features.py'), input], {
    encoding: 'utf8',
    timeout: 240000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error((res.stderr || 'cv_features.py завершился с ошибкой').slice(0, 500));
  }
  return JSON.parse(res.stdout || '[]');
}

async function main() {
  mkdirSync(TMP, { recursive: true });
  const picked = pickPhotos();
  log(`Фото к обработке: ${picked.length} (до ${perCar} на машину, из них удалённых до ${remoteLimit})`);
  let remoteBudget = remoteLimit;
  const items = [];
  for (const item of picked) {
    if (item.path) {
      items.push({ id: item.id, path: item.path });
      continue;
    }
    if (remoteBudget <= 0) continue;
    remoteBudget -= 1;
    const file = await downloadRemote(item);
    if (file) items.push({ id: item.id, path: file });
  }
  log(`Файлов готово: ${items.length} (удалённых скачано ${remoteLimit - remoteBudget})`);
  if (!items.length) {
    log('Все фотографии уже имеют CV-признаки.');
    return;
  }
  let done = 0;
  let failed = 0;
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    const out = hashChunk(chunk);
    for (const item of out) {
      if (item.error) {
        failed += 1;
        continue;
      }
      if (!dry) {
        run('UPDATE photos SET dhash = ?, color_hash = ?, orb_count = ? WHERE id = ?', [
          item.dhash,
          item.color_hash,
          item.orb_count,
          item.id,
        ]);
      }
      done += 1;
    }
    log(`Обработано ${Math.min(i + CHUNK, items.length)}/${items.length}, признаков ${done}, ошибок ${failed}`);
  }
  log(`Готово: ${done} CV-признаков${dry ? ' (dry-run, не записано)' : ''}, ошибок ${failed}.`);
}

try {
  main();
} catch (err) {
  console.error('Ошибка:', err.message);
  process.exit(1);
}
