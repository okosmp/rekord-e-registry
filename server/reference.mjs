/** Справочные данные по семейству Rekord E. Числа даны как ориентир и правятся в интерфейсе. */

export const MODELS = [
  {
    code: 'E1',
    name: 'Rekord E1',
    years: '1977 – 1982',
    from: 1977,
    to: 1982,
    summary:
      'Первое поколение Rekord E: полностью новая платформа вместо Rekord D, угловатый трёхобъёмный кузов, передняя подвеска McPherson, задний мост на пружинах, двигатели CIH. В сентябре 1982 года заменён на E2.',
    bodies: ['sedan2', 'sedan4', 'caravan3', 'caravan5'],
    engines: ['17N', '17S', '19N', '19S', '20N', '20S', '20E', '21D', '23D'],
    note: 'Хромовая решётка, круглые/прямоугольные фары ранних и поздних выпусков, хромированные бамперы.',
  },
  {
    code: 'E2',
    name: 'Rekord E2',
    years: '1982 – 1986',
    from: 1982,
    to: 1986,
    summary:
      'Модернизация 1982 года: новая передняя часть с широкой решёткой, изменённая панель приборов, улучшенная шумоизоляция, гамма моторов с 1.8 и впрысковым 2.2. Выпуск завершён в 1986 году, преемник — Omega A.',
    bodies: ['sedan2', 'sedan4', 'caravan5'],
    engines: ['18N', '18S', '20N', '20S', '20E', '22E', '21D', '23D', '23TD'],
    note: 'Широкая чёрная решётка с хромированной полосой, бамперы в цвет кузова у поздних версий.',
  },
];

export const ENGINES = [
  { code: '17N', label: '1.7 N', cc: 1698, ps: 60, fuel: 'petrol', series: ['E1'], years: '1977–1982' },
  { code: '17S', label: '1.7 S', cc: 1698, ps: 75, fuel: 'petrol', series: ['E1'], years: '1977–1982' },
  { code: '19N', label: '1.9 N', cc: 1897, ps: 75, fuel: 'petrol', series: ['E1'], years: '1977–1982' },
  { code: '19S', label: '1.9 S', cc: 1897, ps: 90, fuel: 'petrol', series: ['E1'], years: '1977–1982' },
  { code: '20N', label: '2.0 N', cc: 1979, ps: 90, fuel: 'petrol', series: ['E1', 'E2'], years: '1977–1986' },
  { code: '20S', label: '2.0 S', cc: 1979, ps: 100, fuel: 'petrol', series: ['E1', 'E2'], years: '1977–1986' },
  { code: '20E', label: '2.0 E', cc: 1979, ps: 110, fuel: 'petrol', series: ['E1', 'E2'], years: '1977–1986' },
  { code: '18N', label: '1.8 N', cc: 1796, ps: 75, fuel: 'petrol', series: ['E2'], years: '1982–1986' },
  { code: '18S', label: '1.8 S', cc: 1796, ps: 90, fuel: 'petrol', series: ['E2'], years: '1982–1986' },
  { code: '22E', label: '2.2 i', cc: 2197, ps: 115, fuel: 'petrol', series: ['E2'], years: '1984–1986' },
  { code: '21D', label: '2.1 D', cc: 2068, ps: 60, fuel: 'diesel', series: ['E1'], years: '1977–1982' },
  { code: '23D', label: '2.3 D', cc: 2260, ps: 68, fuel: 'diesel', series: ['E1', 'E2'], years: '1979–1986' },
  { code: '23TD', label: '2.3 TD', cc: 2260, ps: 86, fuel: 'diesel', series: ['E2'], years: '1984–1986' },
];

export const BODIES = [
  { key: 'sedan2', label: 'Седан 2-дв.', short: '2-дв. седан' },
  { key: 'sedan4', label: 'Седан 4-дв.', short: '4-дв. седан' },
  { key: 'caravan3', label: 'Caravan 3-дв.', short: '3-дв. универсал' },
  { key: 'caravan5', label: 'Caravan 5-дв.', short: '5-дв. универсал' },
];

export const STATUSES = [
  { key: 'for_sale', label: 'Продаётся' },
  { key: 'sold', label: 'Продана' },
  { key: 'collection', label: 'В коллекции' },
  { key: 'unknown', label: 'Судьба неизвестна' },
  { key: 'scrapped', label: 'Разобрана' },
];

export const SOURCES = [
  { key: 'drom', label: 'Drom.ru', site: 'https://www.drom.ru' },
  { key: 'avito', label: 'Avito', site: 'https://www.avito.ru' },
  { key: 'auto_ru', label: 'Auto.ru', site: 'https://auto.ru' },
  { key: 'drive2', label: 'Drive2', site: 'https://www.drive2.ru' },
  { key: 'autoria', label: 'Auto.RIA (UA)', site: 'https://auto.ria.com' },
  { key: 'carspotter', label: 'Carspotter', site: '' },
  { key: 'kufar', label: 'Kufar (BY)', site: 'https://auto.kufar.by' },
  { key: 'opelrekord', label: 'Форум OpelRekord.ru', site: 'https://opelrekord.ru' },
  { key: 'oldcarfoto', label: 'OldCarFoto.ru', site: 'https://oldcarfoto.ru' },
  { key: 'nomerogram', label: 'Nomerogram.ru', site: 'https://nomerogram.ru' },
  { key: 'rdw', label: 'RDW Open Data (NL)', site: 'https://opendata.rdw.nl' },
  { key: 'commons', label: 'Wikimedia Commons', site: 'https://commons.wikimedia.org' },
  { key: 'import', label: 'Импорт', site: '' },
  { key: 'manual', label: 'Внесено вручную', site: '' },
];

/**
 * География реестра. Основной фокус — Россия и СНГ, поэтому эти страны идут
 * первыми и помечены флагом `cis`. Остальные страны остаются в списке, потому
 * что машины оттуда тоже встречаются в реестре.
 */
export const COUNTRIES = [
  { name: 'Россия', cis: true },
  { name: 'Беларусь', cis: true },
  { name: 'Казахстан', cis: true },
  { name: 'Украина', cis: true },
  { name: 'Узбекистан', cis: true },
  { name: 'Кыргызстан', cis: true },
  { name: 'Таджикистан', cis: true },
  { name: 'Армения', cis: true },
  { name: 'Азербайджан', cis: true },
  { name: 'Молдова', cis: true },
  { name: 'Туркменистан', cis: true },
  { name: 'Грузия', cis: true },
  { name: 'СССР', cis: false },
  { name: 'Литва', cis: false },
  { name: 'Латвия', cis: true },
  { name: 'Эстония', cis: true },
  { name: 'Германия', cis: false },
  { name: 'ФРГ', cis: false },
  { name: 'Польша', cis: false },
  { name: 'Чехия', cis: false },
  { name: 'Словакия', cis: false },
  { name: 'Венгрия', cis: false },
  { name: 'Австрия', cis: false },
  { name: 'Швейцария', cis: false },
  { name: 'Финляндия', cis: false },
  { name: 'Нидерланды', cis: false },
];

export const CIS_COUNTRIES = COUNTRIES.filter((c) => c.cis).map((c) => c.name);

export const isCisCountry = (name) =>
  CIS_COUNTRIES.some((c) => c.toLowerCase() === String(name || '').toLowerCase().trim());

/** Палитра кузовных цветов эпохи — из брошюр и каталогов. */
export const COLORS = [
  { name: 'Saharabeige', hex: '#cdbb9a' },
  { name: 'Champagner', hex: '#c4b391' },
  { name: 'Braun', hex: '#6b4a2f' },
  { name: 'Saphirblau', hex: '#2c4a70' },
  { name: 'Ozeanblau', hex: '#3f6288' },
  { name: 'Hellblau', hex: '#9db6c9' },
  { name: 'Smaragdgrün', hex: '#2f5a45' },
  { name: 'Kardinalrot', hex: '#8f2f2a' },
  { name: 'Silbermetallic', hex: '#b9bcc0' },
  { name: 'Anthrazitgrau', hex: '#4a4c50' },
  { name: 'Weiß', hex: '#e8e6e0' },
  { name: 'Hellgelb', hex: '#e3d18a' },
  { name: 'Orange', hex: '#d1662a' },
  { name: 'Schwarz', hex: '#1d1e20' },
];

export const TRANSMISSIONS = [
  { key: '4MT', label: '4-ст. механика' },
  { key: '5MT', label: '5-ст. механика' },
  { key: '3AT', label: '3-ст. автомат' },
];
