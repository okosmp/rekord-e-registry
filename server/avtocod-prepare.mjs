import { all } from './db.mjs';
import { avtocodUrl } from './collectors/avtocod.mjs';

const limit = Number(process.argv.find(a=>a.startsWith('--limit='))?.split('=')[1]) || 20;
const offset = Number(process.argv.find(a=>a.startsWith('--offset='))?.split('=')[1]) || 0;

const rows = all(`SELECT id, registry_no, plate, year, year_confidence FROM cars WHERE country='Россия' AND year_confidence='low' AND plate IS NOT NULL AND plate!='' AND COALESCE(notes,'') NOT LIKE '%⚠ avtocod.ru:%' ORDER BY id LIMIT ? OFFSET ?`, [limit, offset]);
for (const r of rows) {
  console.log(JSON.stringify({ id: r.id, registry_no: r.registry_no, plate: r.plate, year: r.year, url: avtocodUrl(r.plate) }));
}
const total = all("SELECT COUNT(*) c FROM cars WHERE country='Россия' AND year_confidence='low' AND plate IS NOT NULL AND plate!='' AND COALESCE(notes,'') NOT LIKE '%⚠ avtocod.ru:%'")[0].c;
console.error('# total target:', total);
