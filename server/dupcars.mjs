// Поиск машин-дубликатов: несколько независимых признаков, общий балл
// уверенности и объединение связанных пар в группы.
//
// Признаки (баллы складываются, максимум 100):
//   - одинаковый госномер (в каноническом виде) ......... 100
//   - одинаковый VIN / номер кузова ...................... 100
//   - одна и та же страница объявления ................... 85
//   - совпадают год, кузов, мотор, цвет и город ......... 25 (слабый признак, не объединяет сам по себе)
//   - одинаковые или очень похожие фото (pHash / URL) .... 70..25
//   - один владелец + тот же город и близкий год .......... 45
//   - похожий госномер или VIN (1–2 отличия) ............. 20..10
//   - небольшая поддержка контекстом (год, кузов, цвет,
//     город, источник) ................................... до +30
//
// Группа показывается при балле пары не ниже 40. Пары, которые
// пользователь отметил как «Разные», исключаются.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, all } from './db.mjs';
import { normalizePlate } from './plate.mjs';

const SCORE_MIN = 40;

const STRONG_REASONS = new Set([
  'одинаковый гос. номер', 'одинаковый VIN / номер кузова',
  'одна и та же страница объявления',
  'совпадают фотографии', 'почти одинаковые фотографии',
  'одинаковые ссылки на фото',
  'почти одинаковые фотографии (CLIP)', 'очень похожие фотографии (CLIP)',
  'один владелец и похожие данные',
]);
function hasStrongReason(e) {
  return (e.reasons || []).some((r) => STRONG_REASONS.has(r));
}

const normPlateKey = (p) => {
  const n = normalizePlate(p);
  if (!n) return '';
  return String(n).toUpperCase().replace(/[^0-9A-ZА-ЯЁІЇЄҐ]/g, '');
};

// Похожесть фото — слабый признак: одинаковые ракурсы бывают у разных машин.
// Если у обеих машин есть номера и они явно разные, похожесть фото не считаем.
const plateCompat = (a, b) => {
  const pa = normPlateKey(a.plate), pb = normPlateKey(b.plate);
  if (!pa || !pb) return true;
  if (pa === pb) return true;
  if (levAtMost(pa, pb, 2) <= 2) return true;
  if (pa.length >= 5 && pb.length >= 5 && (pa.includes(pb) || pb.includes(pa))) return true;
  return false;
};

const normVinKey = (v) => String(v || '').toUpperCase().replace(/\s+/g, '');

const normUrlKey = (u) => {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const url = new URL(s);
    url.hash = '';
    const drop = [];
    for (const k of url.searchParams.keys()) {
      if (/^(utm_|fbclid$|gclid$|yclid$|ref$|from$)/i.test(k)) drop.push(k);
    }
    for (const k of drop) url.searchParams.delete(k);
    return url.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return s.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
  }
};

const normOwnerKey = (o) => String(o || '').trim().toLowerCase().replace(/\s+/g, ' ');

const cityKey = (c) => String(c || '').toLowerCase().replace(/ё/g, 'е')
  .split('/')[0].split(',')[0].replace(/[^a-zа-яіїєґ0-9-]/g, '').trim();

const normColor = (c) => String(c || '').trim().toLowerCase();
const normEngine = (e) => String(e || '').trim().toLowerCase();

/** Расстояние Левенштейна с ранним выходом: возвращает max+1, если больше max. */
function levAtMost(a, b, max) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (max === 0) return 1;
  if (max === 1) {
    if (la === lb) {
      let d = 0;
      for (let i = 0; i < la; i++) if (a.charCodeAt(i) !== b.charCodeAt(i) && ++d > 1) return 2;
      return d;
    }
    const s = la < lb ? a : b;
    const l = la < lb ? b : a;
    let i = 0, j = 0, d = 0;
    while (i < s.length && j < l.length) {
      if (s[i] === l[j]) { i++; j++; } else { d++; j++; if (d > 1) return 2; }
    }
    return d + (l.length - j);
  }
  const INF = max + 1;
  let prev = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    const cur = new Array(lb + 1).fill(INF);
    cur[0] = i;
    const from = Math.max(1, i - max);
    const to = Math.min(lb, i + max);
    let rowMin = cur[0];
    for (let j = from; j <= to; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = prev[j - 1] + cost;
      const ins = prev[j] + 1;
      const del = cur[j - 1] + 1;
      if (ins < v) v = ins;
      if (del < v) v = del;
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return INF;
    prev = cur;
  }
  return prev[lb] <= max ? prev[lb] : INF;
}

// --- pHash ---
function hexToBits(hex) {
  const s = String(hex || '').toLowerCase();
  if (!/^[0-9a-f]{8,16}$/.test(s)) return null;
  const full = s.padStart(16, '0');
  const hi = parseInt(full.slice(0, 8), 16) >>> 0;
  const lo = parseInt(full.slice(8), 16) >>> 0;
  return { hi, lo, full };
}

const POP16 = new Uint8Array(65536);
for (let i = 1; i < 65536; i++) POP16[i] = POP16[i >> 1] + (i & 1);

function popcount32(x) {
  return POP16[x & 0xffff] + POP16[(x >>> 16) & 0xffff];
}

function hammingBits(a, b) {
  return popcount32(a.hi ^ b.hi) + popcount32(a.lo ^ b.lo);
}

export function findDuplicateCandidates() {
  const cars = all('SELECT * FROM cars ORDER BY year, registry_no');
  const photos = all('SELECT car_id, url, phash, position FROM photos WHERE COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0 ORDER BY car_id, position, id');

  const dismissed = new Set();
  for (const r of all('SELECT a, b FROM duplicate_dismissals')) {
    dismissed.add(`${r.a}|${r.b}`);
    dismissed.add(`${r.b}|${r.a}`);
  }
  const isDismissed = (a, b) => dismissed.has(`${a}|${b}`);

  // Фото по машинам
  const photosByCar = new Map();
  for (const p of photos) {
    if (!photosByCar.has(p.car_id)) photosByCar.set(p.car_id, []);
    photosByCar.get(p.car_id).push(p);
  }

  const edges = new Map(); // "a|b" (a < b) → { a, b, score, reasons, keys }
  function addEdge(a, b, points, reason, key) {
    if (!a || !b || a.id === b.id) return;
    if (isDismissed(a.id, b.id)) return;
    const [x, y] = a.id < b.id ? [a, b] : [b, a];
    const k = `${x.id}|${y.id}`;
    let e = edges.get(k);
    if (!e) {
      e = { a: x, b: y, score: 0, reasons: [], keys: [] };
      edges.set(k, e);
    }
    e.score += points;
    if (reason && !e.reasons.includes(reason)) e.reasons.push(reason);
    if (key && !e.keys.includes(key)) e.keys.push(key);
  }

  // 1. Одинаковый госномер
  {
    const map = new Map();
    for (const c of cars) {
      const k = normPlateKey(c.plate);
      if (!k || k.length < 4) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(c);
    }
    for (const [k, list] of map) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          addEdge(list[i], list[j], 100, 'одинаковый гос. номер', k);
        }
      }
    }
  }

  // 2. Одинаковый VIN / номер кузова
  {
    const map = new Map();
    for (const c of cars) {
      const k = normVinKey(c.vin);
      if (!k || k.length < 5) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(c);
    }
    for (const [k, list] of map) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          addEdge(list[i], list[j], 100, 'одинаковый VIN / номер кузова', k);
        }
      }
    }
  }

  // 3. Одна и та же страница объявления
  {
    const map = new Map();
    for (const c of cars) {
      const k = normUrlKey(c.source_url);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(c);
    }
    for (const [k, list] of map) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          addEdge(list[i], list[j], 85, 'одна и та же страница объявления', k);
        }
      }
    }
  }

  // 4. Совпадает год, кузов, мотор, цвет и город
  {
    const map = new Map();
    for (const c of cars) {
      if (!c.year || !c.body || !c.engine_label || !c.color_name || !c.city) continue;
      const k = [c.year, c.body, normEngine(c.engine_label), normColor(c.color_name), cityKey(c.city)].join('|');
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(c);
    }
    for (const [k, list] of map) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          addEdge(list[i], list[j], 25, 'совпадают год, кузов, мотор, цвет и город', k);
        }
      }
    }
  }

  // 5. Один владелец + похожие данные
  {
    const map = new Map();
    for (const c of cars) {
      const k = normOwnerKey(c.owner);
      if (k.length < 3) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(c);
    }
    for (const [k, list] of map) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i], b = list[j];
          const ca = cityKey(a.city), cb = cityKey(b.city);
          const sameCity = ca && cb && ca === cb;
          const cityCompatible = sameCity || !ca || !cb;
          const yearDiff = a.year && b.year ? Math.abs(a.year - b.year) : null;
          const sameYear = yearDiff === 0 || yearDiff === 1;
          const sameBody = a.body && b.body && a.body === b.body;
          if (cityCompatible && sameYear && (sameCity || sameBody)) {
            addEdge(a, b, 25, 'один владелец и похожие данные', k);
          } else if (sameCity) {
            addEdge(a, b, 10, 'один владелец и город', k);
          }
        }
      }
    }
  }

  // 6. Фото: одинаковые URL и одинаковый/близкий pHash (по всем фото машин)
  {
    // 6a. одинаковые ссылки на фото
    const urlCars = new Map();
    for (const p of photos) {
      if (!p.url) continue;
      if (!urlCars.has(p.url)) urlCars.set(p.url, new Set());
      urlCars.get(p.url).add(p.car_id);
    }
    const byId = new Map(cars.map((c) => [c.id, c]));
    const sharedUrlCount = new Map();
    for (const [url, set] of urlCars) {
      if (set.size < 2 || set.size > 3) continue; // 4+ машин — переиспользованная картинка
      const list = [...set].map((id) => byId.get(id)).filter(Boolean);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const k = `${list[i].id}|${list[j].id}`;
          sharedUrlCount.set(k, (sharedUrlCount.get(k) || 0) + 1);
          addEdge(list[i], list[j], 35, 'одинаковые ссылки на фото', url);
        }
      }
    }
    // бонус за несколько общих фото (до +35)
    for (const [k, n] of sharedUrlCount) {
      if (n < 2) continue;
      const e = edges.get(k);
      if (e) e.score += Math.min(35, (n - 1) * 10);
    }

    // 6b. pHash всех фото
    const ph = [];
    for (const p of photos) {
      const bits = hexToBits(p.phash);
      if (!bits) continue;
      ph.push({ carId: p.car_id, bits });
    }
    // индекс по 8 байтам: при расстоянии ≤ 7 хотя бы один байт совпадает;
    // берём пары, у которых совпало ≥ 2 байта — это резко сокращает перебор.
    const bands = Array.from({ length: 8 }, () => new Map());
    for (let i = 0; i < ph.length; i++) {
      const full = ph[i].bits.full;
      for (let b = 0; b < 8; b++) {
        const v = parseInt(full.slice(b * 2, b * 2 + 2), 16);
        const m = bands[b];
        if (!m.has(v)) m.set(v, []);
        m.get(v).push(i);
      }
    }
    const nearest = new Map(); // "carA|carB" → min distance (≤10)
    const NEAR_LIMIT = 10;
    for (let i = 0; i < ph.length; i++) {
      const full = ph[i].bits.full;
      const counts = new Map();
      for (let b = 0; b < 8; b++) {
        const v = parseInt(full.slice(b * 2, b * 2 + 2), 16);
        const list = bands[b].get(v);
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          counts.set(j, (counts.get(j) || 0) + 1);
        }
      }
      for (const [j, cnt] of counts) {
        if (cnt < 2 && NEAR_LIMIT > 3) continue;
        const other = ph[j];
        if (other.carId === ph[i].carId) continue;
        const dist = hammingBits(ph[i].bits, other.bits);
        if (dist > NEAR_LIMIT) continue;
        const [x, y] = [ph[i].carId, other.carId].sort();
        const k = `${x}|${y}`;
        if (!nearest.has(k) || nearest.get(k) > dist) nearest.set(k, dist);
      }
    }
    for (const [k, dist] of nearest) {
      const [x, y] = k.split('|');
      const a = byId.get(x), b = byId.get(y);
      if (!a || !b) continue;
      // pHash совпадение само по себе часто ложно для однотипных машин
      // (похожий ракурс съёмки). Оставляем только при совпадении контекста.
      const pa = normPlateKey(a.plate), pb = normPlateKey(b.plate);
      const bothNoPlate = !pa || !pb;
      const ctxCount = [
        !!(a.year && b.year && a.year === b.year),
        !!(cityKey(a.city) && cityKey(a.city) === cityKey(b.city)),
        !!(a.color_simple && b.color_simple && normColor(a.color_simple) === normColor(b.color_simple)),
        !!(a.color_name && b.color_name && normColor(a.color_name) === normColor(b.color_name)),
      ].filter(Boolean).length;
      const sameCtx = bothNoPlate ? ctxCount >= 2 : ctxCount >= 1;
      if (!sameCtx) continue;
      if (!plateCompat(a, b)) continue;
      // похожие фото сами по себе: точное совпадение — сильный признак,
      // далёкое сходство (9–10 бит) — только подсказка
      if (dist === 0) addEdge(a, b, 75, 'совпадают фотографии', k);
      else if (dist <= 4) addEdge(a, b, 60, 'почти одинаковые фотографии', k);
      else if (dist <= 8) addEdge(a, b, 30, 'похожие фотографии', k);
      else addEdge(a, b, 12, 'слегка похожие фотографии', k);
    }
  }

  // 6c. Похожие фото по CLIP-эмбеддингам (scripts/photo-dedup.py).
  //     Распознавание ракурса/типа/цвета/кузова помогает отобрать пары:
  //     в отчёт попадают только фото с совпадающим контекстом машины.
  try {
    const report = JSON.parse(readFileSync(join(ROOT, 'data', 'photo-duplicates.json'), 'utf8'));
    const carById = new Map(cars.map((c) => [c.id, c]));
    for (const pair of report.pairs || []) {
      const a = carById.get(pair.a?.carId), b = carById.get(pair.b?.carId);
      if (!a || !b) continue;
      if (!plateCompat(a, b)) continue;
      const sim = Number(pair.sim) || 0;
      if (sim >= 0.985) addEdge(a, b, 70, 'почти одинаковые фотографии (CLIP)', `${pair.a.photoId} / ${pair.b.photoId}`);
      else addEdge(a, b, 40, 'очень похожие фотографии (CLIP)', `${pair.a.photoId} / ${pair.b.photoId}`);
    }
  } catch { /* отчёта ещё нет */ }

  // 7. Похожий госномер / VIN (1–2 отличия). Добавляет баллы только к парам
  // с другими подтверждениями или при совпадении контекста.
  {
    const addNear = (items, label, base1, base2) => {
      // блокировка по длине
      const byLen = new Map();
      for (const it of items) {
        if (it.n.length < 6) continue;
        if (!byLen.has(it.n.length)) byLen.set(it.n.length, []);
        byLen.get(it.n.length).push(it);
      }
      const lens = [...byLen.keys()].sort((a, b) => a - b);
      const pairs = [];
      for (const la of lens) {
        for (const lb of lens) {
          if (lb < la || lb - la > 2) continue;
          const A = byLen.get(la), B = byLen.get(lb);
          for (let i = 0; i < A.length; i++) {
            const start = la === lb ? i + 1 : 0;
            for (let j = start; j < B.length; j++) {
              const d = levAtMost(A[i].n, B[j].n, 2);
              if (d >= 1 && d <= 2) pairs.push({ d, a: A[i].c, b: B[j].c, v: A[i].n, w: B[j].n });
            }
          }
        }
      }
      for (const { d, a, b, v, w } of pairs) {
        addEdge(a, b, d === 1 ? base1 : base2, `${label} (${d === 1 ? '1 отличие' : '2 отличия'})`, `${v} / ${w}`);
      }
    };
    addNear(cars.filter((c) => normPlateKey(c.plate)).map((c) => ({ c, n: normPlateKey(c.plate) })), 'похожий гос. номер', 22, 8);
    addNear(cars.filter((c) => normVinKey(c.vin)).map((c) => ({ c, n: normVinKey(c.vin) })), 'похожий VIN', 22, 8);
  }

  // 8. Небольшая поддержка контекстом для уже найденных пар
  for (const e of edges.values()) {
    const a = e.a, b = e.b;
    if (!e.reasons.length) continue;
    if (a.year && b.year && Math.abs(a.year - b.year) <= 1) e.score += 8;
    if (a.body && b.body && a.body === b.body) e.score += 4;
    if (a.source && b.source && a.source === b.source) e.score += 4;
    if (a.color_name && b.color_name && normColor(a.color_name) === normColor(b.color_name)) e.score += 6;
    if (a.color_simple && b.color_simple && normColor(a.color_simple) === normColor(b.color_simple)) e.score += 4;
    if (a.series && b.series && a.series === b.series) e.score += 3;
    const ca = cityKey(a.city), cb = cityKey(b.city);
    if (ca && cb && ca === cb) e.score += 6;
  }

  // 9. Группы. Жёсткие признаки (номер, VIN, страница объявления,
  // отпечаток) объединяем в связные группы; фото и владелец дают пары.
  const HARD = new Set([
    'одинаковый гос. номер', 'одинаковый VIN / номер кузова',
    'одна и та же страница объявления',
  ]);
  const byId = new Map(cars.map((c) => [c.id, c]));
  const parent = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const good = [...edges.values()].filter((e) => {
    if (e.score < SCORE_MIN) return false;
    if (hasStrongReason(e)) return true;
    return e.score >= 70;
  });
  good.sort((a, b) => b.score - a.score);
  const hardEdges = good.filter((e) => e.reasons.some((r) => HARD.has(r)));
  for (const e of hardEdges) union(e.a.id, e.b.id);

  const groups = [];
  const emit = (list, edges) => {
    if (list.length < 2) return;
    edges.sort((a, b) => b.score - a.score);
    const top = edges[0];
    const reasons = [];
    for (const e of edges) for (const r of e.reasons) if (!reasons.includes(r)) reasons.push(r);
    const reason = reasons.slice(0, 3).join(' · ');
    const key = top.keys[0] || list.map((c) => c.registry_no).join(' / ');
    groups.push({ reason, key, score: Math.min(100, Math.round(top.score)), cars: list });
  };

  // связные компоненты жёстких пар
  const hardComps = new Map();
  for (const e of hardEdges) {
    const r = find(e.a.id);
    if (!hardComps.has(r)) hardComps.set(r, { ids: new Set(), edges: [] });
    hardComps.get(r).ids.add(e.a.id);
    hardComps.get(r).ids.add(e.b.id);
    hardComps.get(r).edges.push(e);
  }
  const hardRoot = (id) => parent.has(id) ? find(id) : null;
  for (const comp of hardComps.values()) {
    const list = [...comp.ids].map((id) => byId.get(id)).filter(Boolean)
      .sort((a, b) => (a.year || 0) - (b.year || 0) || String(a.registry_no).localeCompare(String(b.registry_no)));
    emit(list, comp.edges);
  }
  // остальные пары — отдельными группами (если ещё не в одной жёсткой группе)
  for (const e of good) {
    if (e.reasons.some((r) => HARD.has(r))) continue;
    const ra = hardRoot(e.a.id), rb = hardRoot(e.b.id);
    if (ra !== null && ra === rb) continue;
    const list = [e.a, e.b].sort((a, b) => (a.year || 0) - (b.year || 0) || String(a.registry_no).localeCompare(String(b.registry_no)));
    emit(list, [e]);
  }
  // прикрепляем фото к машинам, чтобы в интерфейсе было видно,
  // на основании каких снимков найден дубль
  for (const g of groups) {
    for (const c of g.cars) {
      if (!c.photos) {
        c.photos = all('SELECT * FROM photos WHERE car_id = ? AND COALESCE(disputed, 0) = 0 AND COALESCE(hidden, 0) = 0 ORDER BY (year IS NULL), year ASC, position ASC, id ASC', [c.id]);
      }
    }
  }
  groups.sort((a, b) => b.score - a.score || a.reason.localeCompare(b.reason));
  return groups;
}
