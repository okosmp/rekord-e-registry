import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const DATA_DIR = process.env.REKORD_DATA_DIR || join(ROOT, 'data');
const DB_PATH = join(DATA_DIR, 'rekord.db');
const BACKUP_DIR = join(DATA_DIR, 'backups');

const arg = process.argv[2];
if (!arg) {
  console.error('Укажите файл бэкапа: npm run restore -- data/backups/rekord-....db');
  console.error('Доступные бэкапы:');
  try {
    for (const name of readdirSync(BACKUP_DIR).filter((n) => n.endsWith('.db'))) console.error('  ' + name);
  } catch { /* нет папки */ }
  process.exit(1);
}

const backupPath = resolve(process.cwd(), arg);
if (!existsSync(backupPath)) {
  console.error('Файл бэкапа не найден:', backupPath);
  process.exit(1);
}

mkdirSync(join(DATA_DIR, 'backups'), { recursive: true });

// Безопасная копия текущей базы перед восстановлением.
if (existsSync(DB_PATH)) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safety = join(BACKUP_DIR, `rekord-pre-restore-${stamp}.db`);
  try {
    const db = new DatabaseSync(DB_PATH);
    db.exec(`VACUUM INTO '${safety.replace(/'/g, "''")}'`);
    db.close();
    console.log('Текущая база сохранена как:', safety);
  } catch (err) {
    console.warn('Не удалось сделать безопасную копию текущей базы:', err.message);
  }
}

// Восстановление: копируем файл бэкапа поверх основной базы.
copyFileSync(backupPath, DB_PATH);
// Удаляем WAL/SHM от старой базы, чтобы SQLite не подмешал старые страницы.
for (const suffix of ['-wal', '-shm']) {
  const p = DB_PATH + suffix;
  if (existsSync(p)) try { unlinkSync(p); } catch { /* ignore */ }
}
console.log('База восстановлена из:', backupPath);
console.log('Перезапустите сервер: npm run api (или npm start).');