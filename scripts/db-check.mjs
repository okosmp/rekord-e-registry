import { db } from '../server/db.mjs';

console.log('=== Схема таблицы cars ===');
const cols = db.prepare("PRAGMA table_info(cars)").all();
cols.forEach(c => console.log(' ', c.name, c.type));

console.log('\n=== Статистика ===');
console.log('total cars:', db.prepare('SELECT count(*) c FROM cars').get().c);
console.log('with sources:', db.prepare("SELECT count(*) c FROM cars WHERE sources IS NOT NULL AND sources != ''").get().c);
console.log('with color_simple:', db.prepare("SELECT count(*) c FROM cars WHERE color_simple IS NOT NULL AND color_simple != ''").get().c);
console.log('without country:', db.prepare("SELECT count(*) c FROM cars WHERE country IS NULL OR country=''").get().c);
console.log('photos table rows:', db.prepare('SELECT count(*) c FROM photos').get().c);
console.log('cars with photos:', db.prepare('SELECT count(DISTINCT car_id) c FROM photos').get().c);
console.log('cars without photos:', db.prepare('SELECT count(*) c FROM cars WHERE id NOT IN (SELECT DISTINCT car_id FROM photos)').get().c);
console.log('with plate:', db.prepare("SELECT count(*) c FROM cars WHERE plate IS NOT NULL AND plate != ''").get().c);
console.log('with vin:', db.prepare("SELECT count(*) c FROM cars WHERE vin IS NOT NULL AND vin != ''").get().c);
console.log('with city:', db.prepare("SELECT count(*) c FROM cars WHERE city IS NOT NULL AND city != ''").get().c);
console.log('with exact year:', db.prepare("SELECT count(*) c FROM cars WHERE year IS NOT NULL AND year != 1977 AND year != 1982").get().c);
console.log('sources distribution:');
db.prepare("SELECT source, count(*) c FROM cars GROUP BY source ORDER BY c DESC").all().forEach(r => console.log('  ', r.source, r.c));
console.log('bodies:');
db.prepare("SELECT body, count(*) c FROM cars GROUP BY body ORDER BY c DESC").all().forEach(r => console.log('  ', r.body, r.c));
