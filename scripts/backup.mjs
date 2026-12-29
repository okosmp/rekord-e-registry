import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const DATA_DIR = process.env.REKORD_DATA_DIR || join(ROOT, 'data');
const DB_PATH = join(DATA_DIR, 'rekord.db');
const BACKUP_DIR = join(DATA_DIR, 'backups');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
mkdirSync(BACKUP_DIR, { recursive: true });

if (!existsSync(DB_PATH)) {
  console.error('БД не найдена:', DB_PATH);
  process.exit(1);
}

const db = new DatabaseSync(DB_PATH);
const dest = join(BACKUP_DIR, `rekord-${stamp}.db`);
db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
db.close();
console.log('Бэкап создан:', dest);
