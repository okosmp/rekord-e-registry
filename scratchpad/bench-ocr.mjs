import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all } from '../server/db.mjs';
import { readFileSync } from 'node:fs';

const H = { A:'А',B:'В',E:'Е',K:'К',M:'М',H:'Н',O:'О',P:'Р',C:'С',T:'Т',Y:'У',X:'Х',I:'І',N:'Н',R:'Р',D:'Д',F:'Ф',G:'Г',J:'Л',L:'Л',Q:'О',S:'С',U:'Ц',V:'В',W:'Ш',Z:'З' };
function canon(s){ return [...String(s||'').toUpperCase()].map(ch=>H[ch]||ch).join('').replace(/[^0-9А-ЯЁІЇ]/g,''); }

// collect no-plate-read photo ids from scan data
const rows=[];
for (const f of ['data/pm-all-local-report.jsonl','data/scan-a.jsonl','data/scan-b.jsonl','data/scan-c.jsonl','data/scan-d.jsonl']) {
  if(!existsSync(f)) continue;
  for (const ln of readFileSync(f,'utf8').trim().split('\n').filter(Boolean)) {
    try { const r=JSON.parse(ln); if(r.photo_id!=null && r.status==='no-plate-read') rows.push(r);} catch{}
  }
}
const sample = rows.slice(0, 5);
const CROPS='/tmp/bench-ocr';
mkdirSync(CROPS,{recursive:true});
let total=0;
for (const r of sample) {
  const photoPath = join(ROOT,'public',r.photo_url || r.url);
  if (!existsSync(photoPath)) { console.log(r.photo_id,'missing file'); continue; }
  const t0=Date.now();
  // detect
  const inp=join(CROPS,'input.json'); writeFileSync(inp, JSON.stringify({images:[photoPath]}));
  const outdir=join(CROPS,`b-${Date.now()}`);
  const det=spawnSync('python3',[join(ROOT,'scripts','plate-detect.py'),outdir,inp],{encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024});
  let paths=[];
  if (det.status===0) {
    try {
      const d=JSON.parse(det.stdout||'{"images":[]}');
      const img=d.images&&d.images[0];
      if (img && img.verdict==='plate') {
        for (const c of img.candidates||[]) {
          for (const k of ['crop','crop_bin','crop_deskew','crop_deskew_bin']) if (c[k]) paths.push(c[k]);
          for (const k of Object.keys(c)) if (k.startsWith('crop_rot')) paths.push(c[k]);
        }
      }
    } catch{}
  }
  // paddle on crops
  const uniq=[...new Set(paths.filter(p=>p&&existsSync(p)))];
  let texts=[];
  if (uniq.length) {
    const pin=join(CROPS,'paddle.json'); writeFileSync(pin,JSON.stringify(uniq));
    const pres=spawnSync('python3',[join(ROOT,'scripts','plate-paddleocr.py'),pin],{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
    if (pres.status===0) try { const po=JSON.parse(pres.stdout||'{}'); for(const p of uniq) if(po[p]) texts.push(...po[p]); } catch{}
  }
  // paddle on full
  const fpin=join(CROPS,'paddle-full.json'); writeFileSync(fpin,JSON.stringify([photoPath]));
  const fres=spawnSync('python3',[join(ROOT,'scripts','plate-paddleocr.py'),fpin],{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
  if (fres.status===0) try { const po=JSON.parse(fres.stdout||'{}'); if(po[photoPath]) texts.push(...po[photoPath]); } catch{}
  const dt=(Date.now()-t0)/1000;
  total+=dt;
  console.log(`photo ${r.photo_id}: ${dt.toFixed(1)}s | verdict=${det.status===0?'ok':'FAIL'} | texts=${JSON.stringify(texts.slice(0,5))} | candidates=${uniq.length}`);
}
console.log(`\navg ${ (total/sample.length).toFixed(1)}s/photo, total ${total.toFixed(1)}s for ${sample.length} photos`);
console.log(`extrapolated for 7052 no-plate-read photos: ${(total/sample.length*7052/3600).toFixed(1)} hours`);
