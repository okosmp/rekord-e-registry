import { db } from '../server/db.mjs';

console.log('=== Дубликаты по номеру ===');
const dups = db.prepare("SELECT plate, count(*) c FROM cars WHERE plate IS NOT NULL AND plate != '' GROUP BY plate HAVING c > 1 ORDER BY c DESC LIMIT 30").all();
console.log('plates with dups:', dups.length);
dups.forEach(d => console.log(' ', d.plate, d.c));

console.log('=== Дубликаты по source+source_id ===');
const dup2 = db.prepare("SELECT source, source_id, count(*) c FROM cars WHERE source_id IS NOT NULL AND source_id != '' GROUP BY source, source_id HAVING c > 1 LIMIT 10").all();
console.log('source+id dups:', dup2.length);

console.log('=== Дубликаты по году+кузов+город ===');
const dup3 = db.prepare("SELECT year, body, city, count(*) c FROM cars WHERE year IS NOT NULL AND city IS NOT NULL AND city != '' GROUP BY year, body, city HAVING c > 1 ORDER BY c DESC LIMIT 20").all();
console.log('year+body+city dups:', dup3.length);
dup3.forEach(d => console.log(' ', d.year, d.body, d.city, d.c));
