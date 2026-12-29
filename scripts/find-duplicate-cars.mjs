#!/usr/bin/env node
// Кандидаты на слияние карточек: общий номер или общие фото.
// Только отчёт, без изменений. Запуск: node scripts/find-duplicate-cars.mjs
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(join(ROOT, 'data', 'rekord.db'));

const plateGroups = db.prepare(`
  SELECT plate, COUNT(*) n, GROUP_CONCAT(id) ids, GROUP_CONCAT(registry_no) registry_nos
  FROM cars WHERE plate IS NOT NULL AND TRIM(plate) <> ''
  GROUP BY plate HAVING n > 1 ORDER BY n DESC
`).all();

const photoGroups = db.prepare(`
  SELECT p1.car_id a, p2.car_id b, COUNT(*) shared
  FROM photos p1
  JOIN photos p2 ON p2.url = p1.url AND p2.car_id > p1.car_id
  WHERE p1.hidden=0 AND p1.disputed=0 AND p2.hidden=0 AND p2.disputed=0
  GROUP BY p1.car_id, p2.car_id HAVING shared >= 2
  ORDER BY shared DESC
`).all().map(r => {
  const a = db.prepare('SELECT registry_no, plate FROM cars WHERE id=?').get(r.a);
  const b = db.prepare('SELECT registry_no, plate FROM cars WHERE id=?').get(r.b);
  return { ...r, a_no: a?.registry_no, a_plate: a?.plate, b_no: b?.registry_no, b_plate: b?.plate };
});

const report = { checkedAt: new Date().toISOString(), sharedPlateGroups: plateGroups, sharedPhotoPairs: photoGroups };
writeFileSync(join(ROOT, 'data', 'duplicate-car-candidates.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ checkedAt: report.checkedAt, sharedPlateGroups: plateGroups.length, sharedPhotoPairs: photoGroups.length }, null, 2));
