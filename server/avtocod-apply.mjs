import { readFileSync } from 'node:fs';
import { getCar, updateCar } from './store.mjs';

const file = process.argv[2];
if (!file) { console.error('usage: node avtocod-apply.mjs results.json'); process.exit(1); }
const data = JSON.parse(readFileSync(file, 'utf8'));

// Отчёт avtocod может относиться к другому автомобилю, если номер уже
// перешёл к новой машине. Принимаем год только для Opel / Опель.
const HOMOGLYPHS = { 'А':'A','В':'B','Е':'E','К':'K','М':'M','Н':'H','О':'O','Р':'P','С':'C','Т':'T','У':'Y','Х':'X' };
function isOpel(r) {
  const raw = `${r.title || ''} ${r.model || ''} ${r.name || ''}`;
  if (!raw.trim()) return true; // старые батчи без названия модели
  const lat = raw.toUpperCase().replace(/[АВЕКМНОРСТУХ]/g, (ch) => HOMOGLYPHS[ch]).toLowerCase();
  const cyr = raw.toLowerCase();
  // Смешанные алфавиты (ОРЕL RЕСОRD) ловим после замены гомоглифов.
  return /opel|rekord|record/.test(lat) || /опель|рекорд/.test(cyr);
}

function addNote(car, text, changeNote) {
  if ((car.notes || '').includes(text)) return;
  try {
    const curSources = Array.isArray(car.sources) ? car.sources : (car.source ? [car.source] : []);
    const mergedSources = [...new Set([...curSources, 'avtocod'])];
    updateCar(car.id, { notes: (car.notes || '') + `\n\n${text}`, sources: mergedSources }, { note: changeNote });
  } catch (e) { console.log('x note', car.registry_no, e.message); }
}

let updated = 0, conflict = 0, skipped = 0, errors = 0, foreign = 0, noted = 0;
for (const r of data) {
  const car = getCar(r.id);
  if (!car) { errors++; console.log('! not found', r.id); continue; }
  const newYear = r.year == null || r.year === '' ? NaN : Number(r.year);
  const hasYear = Number.isFinite(newYear);

  if (!isOpel(r)) {
    foreign++;
    const label = r.title || r.model || r.name || 'неизвестно';
    const tail = hasYear ? `${label}, ${newYear} г.` : `${label}, год не указан`;
    const text = `⚠ avtocod.ru: под номером другая машина (${tail})`;
    addNote(car, text, 'avtocod.ru: другая машина');
    noted++;
    console.log(`! ЧУЖАЯ МАШИНА ${car.registry_no}: ${label} (${hasYear ? newYear : '—'}) — пропуск, пометка в карточке`);
    continue;
  }
  if (!hasYear) {
    skipped++;
    const text = '⚠ avtocod.ru: год выпуска не указан';
    addNote(car, text, 'avtocod.ru: нет года');
    noted++;
    console.log(`~ нет года ${car.registry_no} — пометка в карточке`);
    continue;
  }
  if (newYear < 1977 || newYear > 1986) {
    foreign++;
    const text = `⚠ avtocod.ru: год вне диапазона (${newYear} г.)`;
    addNote(car, text, 'avtocod.ru: год вне диапазона');
    noted++;
    console.log(`! ГОД ВНЕ ДИАПАЗОНА ${car.registry_no}: ${newYear} — пропуск, пометка в карточке`);
    continue;
  }
  if (car.year_confidence === 'low') {
    // ориентировочный год — смело меняем
    try {
      const curSources = Array.isArray(car.sources) ? car.sources : (car.source ? [car.source] : []);
      const mergedSources = [...new Set([...curSources, 'avtocod'])];
      updateCar(car.id, { year: newYear, year_confidence: 'high', sources: mergedSources }, { note: 'avtocod.ru: год уточнён' });
      updated++;
      console.log(`+ ${car.registry_no}: ${car.year} -> ${newYear}`);
    } catch (e) { errors++; console.log('x', car.registry_no, e.message); }
  } else {
    // точный год — проверяем расхождение
    if (car.year !== newYear) {
      conflict++;
      console.log(`? CONFLICT ${car.registry_no}: db=${car.year} avtocod=${newYear} (требует ручного решения)`);
      addNote(car, `⚠ Конфликт года: в базе ${car.year}, по автокоду ${newYear}`, 'avtocod.ru: конфликт года');
    } else {
      skipped++;
      console.log(`= ${car.registry_no}: совпадает (${newYear})`);
    }
  }
}
console.log(`\nИтог: обновлено ${updated}, конфликтов ${conflict}, пропусков ${skipped}, чужих/вне диапазона ${foreign}, пометок ${noted}, ошибок ${errors}`);
