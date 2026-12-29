#!/usr/bin/env node
// Проверка целостности: строки фото в БД <-> файлы на диске.
// Запуск: node scripts/photo-integrity-check.mjs
import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(join(ROOT, 'data', 'rekord.db'));
const photos = db.prepare('SELECT id, car_id, url, hidden, disputed FROM photos').all();
const missing = [];
const zero = [];
let ok = 0;
for (const p of photos) {
  const url = String(p.url || '');
  if (!url.startsWith('/images/')) continue; // remote URLs checked separately
  const file = join(ROOT, 'public', url);
  if (!existsSync(file)) { missing.push({ id: p.id, car_id: p.car_id, url, hidden: p.hidden, disputed: p.disputed }); continue; }
  const st = statSync(file);
  if (st.size < 100) { zero.push({ id: p.id, car_id: p.car_id, url, size: st.size }); continue; }
  ok++;
}
const report = { checkedAt: new Date().toISOString(), total: photos.length, localOk: ok, missing: missing.length, zeroByte: zero.length, missingRows: missing, zeroRows: zero };
writeFileSync(join(ROOT, 'data', 'photo-integrity-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ checkedAt: report.checkedAt, total: report.total, localOk: ok, missing: missing.length, zeroByte: zero.length }, null, 2));
if (missing.length) console.log('Missing files (first 10):', missing.slice(0,10).map(x=>x.id+':'+x.url).join(', '));
