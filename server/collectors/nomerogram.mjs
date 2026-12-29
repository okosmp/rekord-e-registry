// Nomerogram.ru: страница машины /e/<id-hash>/ содержит госномер в title и фото на s.nomerogram.ru.
// Прямой доступ с сервера может быть заблокирован (403). Коллектор принимает URL страницы
// и пытается извлечь данные; при неудаче возвращает причину, чтобы пользователь мог
// вставить данные вручную.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function normalizePlate(raw) {
  if (!raw) return '';
  let s = String(raw).toUpperCase().replace(/\s+/g, '');
  const map = { A:'А', B:'В', C:'С', E:'Е', H:'Н', K:'К', M:'М', O:'О', P:'Р', T:'Т', X:'Х', Y:'У' };
  return s.split('').map((ch) => (map[ch] ? map[ch] : ch)).join('');
}

export async function fetchNomerogramPage(url) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
  } catch (e) {
    return { ok: false, error: `Сеть: ${e.message}` };
  }
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const html = await res.text();
  // plate from title: "Номер В035ЕЕ774 - ..."
  let plate = '';
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  if (titleMatch) {
    const m = titleMatch[1].match(/Номер\s+([A-ZА-Я0-9]+)/i);
    if (m) plate = normalizePlate(m[1]);
  }
  // also try og:title / meta
  if (!plate) {
    const m = html.match(/Номер\s+([A-ZА-Я0-9]{5,12})/i);
    if (m) plate = normalizePlate(m[1]);
  }
  // photos
  const photos = [];
  const seen = new Set();
  for (const m of html.matchAll(/s\.nomerogram\.ru\/photo\/[A-Za-z0-9_-]+\.jpg/g)) {
    const u = 'https://' + m[0];
    if (!seen.has(u)) { seen.add(u); photos.push(u); }
  }
  // region/city hint
  let region = '';
  const rm = html.match(/область|край|республика|округ|г\.\s*[А-Яа-я]+/);
  if (rm) region = rm[0];
  return { ok: true, url, plate, photos, region, count: photos.length };
}

export default { fetchNomerogramPage, normalizePlate };
