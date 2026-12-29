// Прикрепляет скачанные фото PlatesMania к карточкам, у которых не было фото.
// Метаданные и файлы подготовлены в /tmp (attach-meta.json, /tmp/pmfix).
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const meta = JSON.parse(fs.readFileSync('/tmp/attach-meta.json', 'utf8'));
const db = new DatabaseSync('data/rekord.db');
const logPath = 'data/nophoto-attach-log.jsonl';
const now = new Date().toISOString();
const insert = db.prepare(`INSERT INTO photos (car_id, url, year, caption, kind, position, created_at)
  VALUES (?, ?, ?, ?, 'spotting', 0, ?)`);
const upd = db.prepare('UPDATE photos SET url = ? WHERE id = ?');
let done = 0;
db.exec('BEGIN');
try {
  for (const m of meta) {
    const info = insert.run(m.car_id, '/images/platesmania/pm-pending.jpg', m.year ?? null, m.caption, now);
    const id = Number(info.lastInsertRowid);
    const rel = `/images/platesmania/pm-${id}.jpg`;
    upd.run(rel, id);
    fs.copyFileSync(m.file, `public${rel}`);
    fs.appendFileSync(logPath, JSON.stringify({
      ts: now, action: 'attach_pm_photo', photo_id: id, registry_no: m.registry_no,
      plate: m.plate, source_url: m.source_url, remote_url: m.remote_url, file: rel,
    }) + '\n');
    done += 1;
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  throw err;
}
console.log('attached', done);
