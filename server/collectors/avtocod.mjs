// avtocod.ru — проверка автомобиля по госномеру.
// Сайт за JS-челленджем (servicepipe), поэтому запросы идут через браузер.

const CYR_TO_LAT = {
  'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M',
  'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T',
  'У': 'Y', 'Х': 'X',
};

export function plateToLatin(plate) {
  const s = String(plate || '').toUpperCase().replace(/\s+/g, '');
  let out = '';
  for (const ch of s) {
    if (CYR_TO_LAT[ch]) out += CYR_TO_LAT[ch];
    else out += ch.toLowerCase();
  }
  return out.toLowerCase();
}

export function avtocodUrl(plate) {
  return `https://avtocod.ru/proverkaavto/${plateToLatin(plate)}?rd=GRZ`;
}
