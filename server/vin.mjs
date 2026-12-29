// Разбор и проверка VIN, а также отделение настоящего VIN от номера кузова.
//
// В реестре поле vin заполняется по-разному: у oldcarfoto и platesmania там
// часто короткий номер кузова (10 цифр), у объявлений — 17-символьный VIN.
// Модуль не ходит в сеть: WMI, год выпуска (10-й символ) и контрольная цифра
// считаются офлайн, поэтому аудит работает на всей базе.

const TRANSLIT = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

// Коды заводов Opel, которые встречаются у машин 1977–1986 годов.
const WMI = {
  W0L: { maker: 'Opel', plant: 'Рюссельсхайм, Германия' },
  W0V: { maker: 'Opel', plant: 'Германия' },
  VSX: { maker: 'Opel', plant: 'Сарагоса, Испания' },
  VXV: { maker: 'Opel', plant: 'Испания' },
  '1G1': { maker: 'Chevrolet / GM', plant: 'США' },
  KLA: { maker: 'Daewoo / GM', plant: 'Южная Корея' },
};

// Год по 10-му символу VIN (стандарт с 1980 года; I, O, Q, U, Z не используются).
const YEAR_CODES = {
  A: 1980, B: 1981, C: 1982, D: 1983, E: 1984, F: 1985, G: 1986, H: 1987,
  J: 1988, K: 1989, L: 1990, M: 1991, N: 1992, P: 1993, R: 1994, S: 1995,
  T: 1996, V: 1997, W: 1998, X: 1999, Y: 2000,
  1: 2001, 2: 2002, 3: 2003, 4: 2004, 5: 2005, 6: 2006, 7: 2007, 8: 2008, 9: 2009,
};

const VIN_CHARS = /^[A-HJ-NPR-Z0-9]+$/;

function checkDigit(vin) {
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    if (i === 8) continue; // контрольная цифра сама в сумму не входит
    const ch = vin[i];
    const value = /\d/.test(ch) ? Number(ch) : TRANSLIT[ch];
    if (value === undefined) return null;
    sum += value * WEIGHTS[i];
  }
  const remainder = sum % 11;
  return remainder === 10 ? 'X' : String(remainder);
}

/**
 * Разобрать значение поля vin.
 * Возвращает { kind, vin, valid, wmi, maker, plant, modelYear, checksumOk, warnings }.
 * kind: 'vin' — 17 символов, 'chassis' — короткий номер кузова, 'unknown' — мусор.
 */
export function analyzeVin(raw) {
  const value = String(raw || '').toUpperCase().replace(/[\s-]/g, '');
  const result = {
    vin: value,
    kind: 'unknown',
    valid: false,
    wmi: null,
    maker: null,
    plant: null,
    modelYear: null,
    checksumOk: null,
    warnings: [],
  };
  if (!value) {
    result.warnings.push('Значение пустое');
    return result;
  }

  if (value.length === 17) {
    result.kind = 'vin';
    result.wmi = value.slice(0, 3);
    const wmiInfo = WMI[result.wmi];
    if (wmiInfo) {
      result.maker = wmiInfo.maker;
      result.plant = wmiInfo.plant;
    } else {
      result.warnings.push(`Неизвестный код завода ${result.wmi}`);
    }
    if (!VIN_CHARS.test(value)) {
      result.warnings.push('Недопустимые символы VIN (I, O, Q или строчные буквы)');
    } else {
      result.valid = true;
      result.modelYear = YEAR_CODES[value[9]] ?? null;
      if (result.modelYear === null) {
        result.warnings.push(`Год по 10-му символу «${value[9]}» не распознан`);
      }
      const expected = checkDigit(value);
      result.checksumOk = expected !== null && expected === value[8];
      if (result.checksumOk === false) {
        result.warnings.push(`Контрольная цифра не совпадает (ожидалась ${expected || '?'}, указана ${value[8]})`);
      }
    }
    return result;
  }

  // Короткие значения: у старых записей это номер кузова или двигателя.
  if (/^[0-9]{4,12}$/.test(value)) {
    result.kind = 'chassis';
    result.warnings.push('Похоже на номер кузова, а не на 17-символьный VIN');
    return result;
  }
  if (value.length >= 11 && value.length <= 16) {
    result.kind = 'chassis';
    result.warnings.push('Неполный VIN (короче 17 символов)');
    return result;
  }
  result.warnings.push('Значение не похоже ни на VIN, ни на номер кузова');
  return result;
}

/**
 * Аудит VIN по списку машин. Отдельно считает настоящие VIN, номера кузова
 * и записи с проблемами (несовпадение года, контрольной цифры, мусор).
 */
export function auditVins(cars) {
  const issues = [];
  let total = 0;
  let vin = 0;
  let chassis = 0;
  let invalid = 0;
  let yearMismatch = 0;
  for (const car of cars) {
    if (!car.vin || !String(car.vin).trim()) continue;
    total += 1;
    const decoded = analyzeVin(car.vin);
    const warnings = [...decoded.warnings];
    if (decoded.kind === 'vin') vin += 1;
    else if (decoded.kind === 'chassis') chassis += 1;
    else invalid += 1;
    if (decoded.kind === 'vin' && decoded.modelYear && car.year
        && Math.abs(decoded.modelYear - car.year) > 1) {
      yearMismatch += 1;
      warnings.push(`Год в VIN (${decoded.modelYear}) расходится с записью (${car.year})`);
    }
    // Номер кузова — не ошибка: он просто хранится в поле vin у старых
    // источников. В список проблем попадают только настоящие VIN и мусор.
    if (warnings.length && decoded.kind !== 'chassis') {
      issues.push({
        carId: car.id,
        registryNo: car.registry_no,
        vin: car.vin,
        year: car.year,
        kind: decoded.kind,
        modelYear: decoded.modelYear,
        checksumOk: decoded.checksumOk,
        warnings,
      });
    }
  }
  issues.sort((a, b) => b.warnings.length - a.warnings.length || a.registryNo.localeCompare(b.registryNo));
  return { total, vin, chassis, invalid, yearMismatch, issues };
}
