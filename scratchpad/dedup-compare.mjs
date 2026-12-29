import { all } from '../server/db.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, statSync } from 'node:fs';

const photos = all('SELECT id, car_id, url, phash, angle, angle_conf, photo_type, photo_type_conf, attr_source, kind, caption, year FROM photos');
const byCar = new Map();
for (const p of photos) { if (!byCar.has(p.car_id)) byCar.set(p.car_id, []); byCar.get(p.car_id).push(p); }

const out = [];
for (const [car, ps] of byCar) {
  const groups = new Map();
  for (const p of ps) {
    let md5 = '';
    try { md5 = createHash('md5').update(readFileSync('public' + p.url)).digest('hex'); } catch { continue; }
    if (!groups.has(md5)) groups.set(md5, []);
    groups.get(md5).push({ ...p, md5, size: (statSync('public' + p.url).size) });
  }
  for (const [md5, list] of groups) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.id - b.id);
    const orig = list[0];
    for (const dup of list.slice(1)) {
      out.push({
        car_id: car,
        md5,
        original: { id: orig.id, url: orig.url, size: orig.size, angle: orig.angle, photo_type: orig.photo_type, attr_source: orig.attr_source, kind: orig.kind, year: orig.year },
        duplicate: { id: dup.id, url: dup.url, size: dup.size, angle: dup.angle, photo_type: dup.photo_type, attr_source: dup.attr_source, kind: dup.kind, year: dup.year },
        same_size: orig.size === dup.size,
        same_url: orig.url === dup.url,
        same_angle: orig.angle === dup.angle,
        same_photo_type: orig.photo_type === dup.photo_type,
        same_attr_source: orig.attr_source === dup.attr_source,
      });
    }
  }
}
writeFileSync('data/dedup-compare.jsonl', out.map(o => JSON.stringify(o)).join('\n') + '\n');
console.log('pairs:', out.length);
