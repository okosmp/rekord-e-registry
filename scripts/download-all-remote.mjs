import { all, run } from '../server/db.mjs';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const DIR = join(ROOT, 'public', 'images', 'remote');
mkdirSync(DIR, { recursive: true });

const rows = all("SELECT id, url FROM photos WHERE url GLOB 'http*'");
console.log('remote photos:', rows.length);

let ok = 0, fail = 0, skip = 0;
for (const r of rows) {
  // determine target ext
  let ext = 'jpg';
  const outBase = join(DIR, String(r.id));
  // check if any ext exists
  const candidates = ['jpg','jpeg','png','webp','gif'];
  let existing = null;
  for (const e of candidates) { if (existsSync(`${outBase}.${e}`)) { existing = e; break; } }
  if (existing) { skip++; continue; }

  try {
  async function tryFetch(url, headers) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(25000), headers });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100) return null;
      return { res, buf };
    } catch { return null; }
  }
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    'Referer': (u => {
      if (u.includes('nomerogram')) return 'https://nomerogram.ru/';
      if (u.includes('platesmania')) return 'https://platesmania.com/';
      return new URL(u).origin + '/';
    })(r.url),
  };
  let result = await tryFetch(r.url, headers);
  if (!result) {
    // fallback via wsrv.nl proxy
    const proxy = 'https://wsrv.nl/?url=' + encodeURIComponent(r.url);
    result = await tryFetch(proxy, { 'User-Agent': headers['User-Agent'] });
  }
    if (!result) { fail++; console.error('FAIL', r.id); continue; }
    const { res, buf } = result;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('png')) e = 'png';
    else if (ct.includes('webp')) e = 'webp';
    else if (ct.includes('gif')) e = 'gif';
    else if (buf[0] === 0x89 && buf[1] === 0x50) e = 'png';
    else if (buf[0] === 0x47 && buf[1] === 0x49) e = 'gif';
    else if (buf[0] === 0x52 && buf[1] === 0x49) e = 'webp';
    const finalPath = `${outBase}.${e}`;
    writeFileSync(finalPath, buf);
    const localUrl = `/images/remote/${r.id}.${e}`;
    run('UPDATE photos SET url = ? WHERE id = ?', [localUrl, r.id]);
    ok++;
    if (ok % 50 === 0) console.log('progress', ok, 'ok /', rows.length, 'fail', fail);
  } catch (err) {
    fail++;
    console.error('ERR', r.id, err.message);
  }
}
console.log('DONE ok', ok, 'fail', fail, 'skip', skip);

