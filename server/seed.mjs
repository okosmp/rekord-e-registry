import { run, get } from './db.mjs';
import { DEMO_CARS } from './seed-data.mjs';
import { createCar } from './store.mjs';

/** Заполняет базу демонстрационными записями. Возвращает число добавленных. */
export function seedDemo({ force = false } = {}) {
  const count = get('SELECT COUNT(*) AS n FROM cars').n;
  if (count > 0 && !force) return 0;

  if (force) {
    run('DELETE FROM photos');
    run('DELETE FROM changes');
    run('DELETE FROM cars');
  }

  let added = 0;
  for (const car of DEMO_CARS) {
    added += 1;
    createCar(
      { ...car, demo: true, source: car.source || 'import' },
      { note: 'Демонстрационная запись реестра' },
    );
  }
  return added;
}

const isCli = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isCli) {
  const force = process.argv.includes('--force');
  const added = seedDemo({ force });
  if (!added) {
    console.log('В базе уже есть записи — используйте --force для перезаписи.');
  } else {
    console.log(`Добавлено демонстрационных записей: ${added}.`);
  }
}
