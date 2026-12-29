import { all, run } from '../server/db.mjs';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const DIR = join(ROOT, 'public', 'images', 'disputed');
mkdirSync(DIR, { recursive: true });

const rows = all("SELECT id, url FROM photos WHERE disputed=1 AND url GLOB 'http*'");
console.log('remote disputed:', rows.length);

let ok = 0, fail = 0;
for (const r of rows) {
  const out = join(DIR, `${r.id}.jpg`); // default jpg; fix ext later
  if (existsSync(out)) { ok++; continue; }
  try {
    const res = await fetch(r.url, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!res.ok) { fail++; console.error('FAIL', r.id, res.status); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100) { fail++; console.error('TINY', r.id); continue; }
    // determine ext from content-type / magic
    let ext = 'jpg';
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('png')) ext = 'png';
    else if (ct.includes('webp')) ext = 'webp';
    else if (ct.includes('gif')) ext = 'gif';
    else {
      // magic
      if (buf[0] === 0x89 && buf[1] === 0x50) ext = 'png';
      else if (buf[0] === 0x47 && buf[1] === 0x49) ext = 'gif';
      else if (buf[0] === 0x52 && buf[1] === 0x49) ext = 'webp';
    }
    const finalPath = join(DIR, `${r.id}.${ext}`);
    writeFileSync(finalPath, buf);
    const localUrl = `/images/disputed/${r.id}.${ext}`;
    run('UPDATE photos SET url = ? WHERE id = ?', [localUrl, r.id]);
    ok++;
    if (ok % 20 === 0) console.log('progress', ok, '/', rows.length);
  } catch (e) {
    fail++;
    console.error('ERR', r.id, e.message);
  }
}
console.log('DONE ok', ok, 'fail', fail);