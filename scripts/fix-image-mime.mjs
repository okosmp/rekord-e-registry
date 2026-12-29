import { all, run } from '../server/db.mjs';
import { renameSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname, basename, extname } from 'node:path';

const ROOT = process.cwd();
function realExt(buf) {
  if (buf[0]===0xff && buf[1]===0xd8 && buf[2]===0xff) return 'jpg';
  if (buf[0]===0x89 && buf[1]===0x50 && buf[2]===0x4e && buf[3]===0x47) return 'png';
  if (buf[0]===0x47 && buf[1]===0x49 && buf[2]===0x46) return 'gif';
  if (buf[0]===0x52 && buf[1]===0x49 && buf[2]===0x46 && buf[3]===0x46 && buf[8]===0x57 && buf[9]===0x45 && buf[10]===0x42 && buf[11]===0x50) return 'webp';
  return null;
}

// Find all local image files with mismatched extension
import { readdirSync, statSync } from 'node:fs';
function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const files = walk(join(ROOT, 'public', 'images'));
let fixed = 0;
for (const f of files) {
  const buf = readFileSync(f);
  const re = realExt(buf);
  if (!re) continue;
  const ext = extname(f).slice(1).toLowerCase();
  if (ext === re) continue;
  // rename
  const newF = f.slice(0, -ext.length) + re; // replace ext
  // careful: use proper replace
  const dir = dirname(f);
  const base = basename(f, '.' + ext);
  const newPath = join(dir, base + '.' + re);
  if (existsSync(newPath)) continue;
  renameSync(f, newPath);
  // update DB url: replace old relative path with new
  const oldRel = f.replace(ROOT + '/public', '');
  const newRel = newPath.replace(ROOT + '/public', '');
  const rows = all('SELECT id FROM photos WHERE url = ?', [oldRel]);
  for (const r of rows) run('UPDATE photos SET url = ? WHERE id = ?', [newRel, r.id]);
  fixed++;
  console.log('fixed', oldRel, '->', newRel);
}
console.log('total fixed', fixed);