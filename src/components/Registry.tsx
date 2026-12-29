import { useEffect, useMemo, useState } from 'react';
import type { Car, Facets, Reference, Stats } from '../types';
import { go } from '../lib/router';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';
import {
  BODY_LABELS, BODY_SHORT, STATUS_LABELS, SOURCE_LABELS, TRANSMISSION_LABELS,
  fmtKm, fmtNumber, fmtPower, fmtPrice, fmtDate, simpleColorHex,
} from '../lib/format';
import { SeriesChip, StatusChip, Swatch } from './ui';

const CIS_VALUE = '__cis';

type SortKey =
  | 'registry_no' | 'year' | 'body' | 'engine_label' | 'power'
  | 'color_name' | 'color_simple' | 'mileage' | 'status' | 'price' | 'updated_at'
  | 'source' | 'sources_count';

interface Filters {
  q: string;
  series: string;
  body: string;
  engine: string;
  engineCode: string;
  color: string;
  colorSimple: string;
  status: string;
  sources: string[];
  country: string;
  city: string;
  region: string;
  year: string;
  yearFrom: string;
  yearTo: string;
  displacement: string;
  power: string;
  fuel: string;
  transmission: string;
  drivetrain: string;
  source: string;
  photo: string;
}

const EMPTY: Filters = {
  q: '', series: '', body: '', engine: '', engineCode: '', color: '', colorSimple: '', status: '', sources: [],
  country: '', city: '', region: '', year: '', yearFrom: '', yearTo: '', displacement: '', power: '', fuel: '',
  transmission: '', drivetrain: '', source: '', photo: '',
};

const SORT_OPTIONS: { value: string; label: string; key: SortKey; dir: 'asc' | 'desc' }[] = [
  { value: 'year-asc', label: 'Год выпуска ↑', key: 'year', dir: 'asc' },
  { value: 'year-desc', label: 'Год выпуска ↓', key: 'year', dir: 'desc' },
  { value: 'power-desc', label: 'Мощность ↓', key: 'power', dir: 'desc' },
  { value: 'price-asc', label: 'Цена ↑', key: 'price', dir: 'asc' },
  { value: 'mileage-asc', label: 'Пробег ↑', key: 'mileage', dir: 'asc' },
  { value: 'updated-desc', label: 'Недавно обновлённые', key: 'updated_at', dir: 'desc' },
  { value: 'reg-asc', label: 'Номер в реестре', key: 'registry_no', dir: 'asc' },
  { value: 'sources-desc', label: 'Больше источников', key: 'sources_count', dir: 'desc' },
  { value: 'source-asc', label: 'По источнику', key: 'source', dir: 'asc' },
  { value: 'color-simple-asc', label: 'Обычный цвет', key: 'color_simple', dir: 'asc' },
];

function compare(a: Car, b: Car, key: SortKey, dir: 'asc' | 'desc'): number {
  const sign = dir === 'asc' ? 1 : -1;
  if (key === 'sources_count') {
    const av = (a.sources && a.sources.length ? a.sources.length : (a.source ? 1 : 0));
    const bv = (b.sources && b.sources.length ? b.sources.length : (b.source ? 1 : 0));
    return (av - bv) * sign;
  }
  if (key === 'source') {
    const av = SOURCE_LABELS[a.source] || a.source || '';
    const bv = SOURCE_LABELS[b.source] || b.source || '';
    if (av === '' && bv !== '') return 1;
    if (bv === '' && av !== '') return -1;
    return String(av).localeCompare(String(bv), 'ru') * sign;
  }
  const av = a[key] as string | number | null;
  const bv = b[key] as string | number | null;
  if (av === null || av === undefined || av === '') return 1;
  if (bv === null || bv === undefined || bv === '') return -1;
  if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sign;
  return String(av).localeCompare(String(bv), 'ru') * sign;
}

export default function Registry({
  cars,
  stats,
  facets,
  reference,
  initialQuery,
  onAdd,
  reload,
  toast,
}: {
  cars: Car[];
  stats: Stats;
  facets: Facets;
  reference: Reference;
  initialQuery?: string;
  onAdd: () => void;
  reload?: () => void;
  toast?: (msg: string, tone?: 'ok' | 'error') => void;
}) {
  const [f, setF] = useState<Filters>(EMPTY);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkField, setBulkField] = useState('color_simple');
  const [bulkValue, setBulkValue] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const cisCountries = reference.cisCountries;
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'year', dir: 'asc' });
  const [view, setView] = useState<'table' | 'grid'>(() => (typeof window !== 'undefined' && window.innerWidth <= 820 ? 'grid' : 'table'));

  const buildQuery = (filters: Filters): string => {
    const params = new URLSearchParams();
    if (filters.q) params.set('q', filters.q);
    if (filters.series) params.set('series', filters.series);
    if (filters.body) params.set('body', filters.body);
    if (filters.engine) params.set('engine', filters.engine);
    if (filters.engineCode) params.set('engineCode', filters.engineCode);
    if (filters.color) params.set('color', filters.color);
    if (filters.colorSimple) params.set('colorSimple', filters.colorSimple);
    if (filters.status) params.set('status', filters.status);
    if (filters.country) params.set('country', filters.country);
    if (filters.city) params.set('city', filters.city);
    if (filters.region) params.set('region', filters.region);
    if (filters.year) params.set('year', filters.year);
    if (filters.yearFrom) params.set('yearFrom', filters.yearFrom);
    if (filters.yearTo) params.set('yearTo', filters.yearTo);
    if (filters.displacement) params.set('displacement', filters.displacement);
    if (filters.power) params.set('power', filters.power);
    if (filters.fuel) params.set('fuel', filters.fuel);
    if (filters.transmission) params.set('transmission', filters.transmission);
    if (filters.drivetrain) params.set('drivetrain', filters.drivetrain);
    if (filters.source) params.set('source', filters.source);
    if (filters.photo) params.set('photo', filters.photo);
    return params.toString();
  };

  const persistFilters = (filters: Filters) => {
    try {
      const qs = buildQuery(filters);
      if (qs) window.sessionStorage.setItem('registryQuery', qs);
      else window.sessionStorage.removeItem('registryQuery');
    } catch {
      /* ignore */
    }
  };

  const set = (patch: Partial<Filters>) => setF((prev) => {
    const next = { ...prev, ...patch };
    persistFilters(next);
    return next;
  });

  const resetFilters = () => {
    setF(EMPTY);
    try { window.sessionStorage.removeItem('registryQuery'); } catch { /* ignore */ }
  };

  useEffect(() => {
    const params = new URLSearchParams(initialQuery || '');
    const get = (k: string) => params.get(k) || '';
    const patch: Partial<Filters> = {};
    if (params.has('q')) patch.q = get('q');
    if (params.has('series')) patch.series = get('series');
    if (params.has('body')) patch.body = get('body');
    if (params.has('engine')) patch.engine = get('engine');
    if (params.has('engineCode')) patch.engineCode = get('engineCode');
    if (params.has('color')) patch.color = get('color');
    if (params.has('colorSimple')) patch.colorSimple = get('colorSimple');
    if (params.has('status')) patch.status = get('status');
    if (params.has('country')) patch.country = get('country');
    if (params.has('city')) patch.city = get('city');
    if (params.has('region')) patch.region = get('region');
    if (params.has('year')) patch.year = get('year');
    if (params.has('yearFrom')) patch.yearFrom = get('yearFrom');
    if (params.has('yearTo')) patch.yearTo = get('yearTo');
    if (params.has('displacement')) patch.displacement = get('displacement');
    if (params.has('power')) patch.power = get('power');
    if (params.has('fuel')) patch.fuel = get('fuel');
    if (params.has('transmission')) patch.transmission = get('transmission');
    if (params.has('drivetrain')) patch.drivetrain = get('drivetrain');
    if (params.has('source')) patch.source = get('source');
    if (params.has('photo')) patch.photo = get('photo');
    setF({ ...EMPTY, ...patch });
    try {
      if (initialQuery) window.sessionStorage.setItem('registryQuery', initialQuery);
    } catch { /* ignore */ }
  }, [initialQuery]);

  const filtered = useMemo(() => {
    const qRaw = f.q.trim();
    const q = qRaw.toLowerCase();
    const normPlate = (v: string) => String(v || '').toUpperCase().replace(/\s+/g, '').replace(/[A-Z]/g, (ch) => ({
      A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х',
    }[ch] || ch));
    const qPlate = normPlate(qRaw);
    return cars
      .filter((c) => {
        if (f.series && c.series !== f.series) return false;
        if (f.body && c.body !== f.body) return false;
        if (f.engine && c.engine_label !== f.engine && c.engine_code !== f.engine) return false;
        if (f.engineCode && c.engine_code !== f.engineCode) return false;
        if (f.color && c.color_name !== f.color) return false;
        if (f.colorSimple && c.color_simple !== f.colorSimple) return false;
        if (f.status && c.status !== f.status) return false;
        if (f.city && c.city !== f.city) return false;
        if (f.region && c.region !== f.region) return false;
        if (f.year && c.year !== Number(f.year)) return false;
        if (f.yearFrom && c.year < Number(f.yearFrom)) return false;
        if (f.yearTo && c.year > Number(f.yearTo)) return false;
        if (f.displacement && c.displacement !== Number(f.displacement)) return false;
        if (f.power && c.power !== Number(f.power)) return false;
        if (f.fuel && c.fuel !== f.fuel) return false;
        if (f.transmission && c.transmission !== f.transmission) return false;
        if (f.drivetrain && c.drivetrain !== f.drivetrain) return false;
        if (f.source && !(c.sources && c.sources.includes(f.source)) && c.source !== f.source) return false;
        if (f.sources.length) {
          const carSources = c.sources && c.sources.length ? c.sources : (c.source ? [c.source] : []);
          if (!f.sources.every((s) => carSources.includes(s))) return false;
        }
        if (f.country === CIS_VALUE) {
          if (!cisCountries.includes(c.country || '')) return false;
        } else if (f.country && c.country !== f.country) return false;
        if (f.photo === 'with' && !(c.photos && c.photos.length)) return false;
        if (f.photo === 'without' && c.photos && c.photos.length) return false;
        if (!qRaw) return true;
        const hay = [
          c.registry_no, c.plate, c.color_name, c.color_simple, c.city, c.country, c.engine_label, c.vin,
          c.owner, c.notes, c.body, c.series, BODY_LABELS[c.body],
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (hay.includes(q)) return true;
        if (qPlate) {
          const pNorm = normPlate(c.plate || '');
          if (pNorm && pNorm.includes(qPlate)) return true;
        }
        return false;
      })
      .sort((a, b) => compare(a, b, sort.key, sort.dir));
  }, [cars, f, sort, cisCountries]);

  const cisCars = useMemo(
    () => cars.filter((c) => cisCountries.includes(c.country || '')).length,
    [cars, cisCountries],
  );
  const withPhotos = useMemo(
    () => cars.filter((c) => c.photos && c.photos.length > 0).length,
    [cars],
  );
  const withoutPhotos = cars.length - withPhotos;

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of cars) {
      const srcs = c.sources && c.sources.length ? c.sources : (c.source ? [c.source] : []);
      for (const s of srcs) counts[s] = (counts[s] || 0) + 1;
    }
    return counts;
  }, [cars]);
  const sourceOptions = (reference.sources || []).filter((s) => (sourceCounts[s.key] || 0) > 0);

  const activeFilters = Object.entries(f).filter(([, v]) =>
    Array.isArray(v) ? v.length > 0 : v !== '',
  ).length;

  const [savedSearches, setSavedSearches] = useState<{ name: string; query: string }[]>(() => {
    try { return JSON.parse(window.localStorage.getItem('savedSearches') || '[]'); }
    catch { return []; }
  });
  const saveCurrentSearch = () => {
    const name = window.prompt('Название сохранённого поиска');
    if (!name) return;
    const next = [...savedSearches, { name, query: buildQuery(f) }];
    setSavedSearches(next);
    window.localStorage.setItem('savedSearches', JSON.stringify(next));
  };
  const applySavedSearch = (qs: string) => {
    const params = new URLSearchParams(qs);
    const get = (k: string) => params.get(k) || '';
    const patch: Partial<Filters> = {};
    if (params.has('q')) patch.q = get('q');
    if (params.has('series')) patch.series = get('series');
    if (params.has('body')) patch.body = get('body');
    if (params.has('engine')) patch.engine = get('engine');
    if (params.has('engineCode')) patch.engineCode = get('engineCode');
    if (params.has('color')) patch.color = get('color');
    if (params.has('colorSimple')) patch.colorSimple = get('colorSimple');
    if (params.has('status')) patch.status = get('status');
    if (params.has('country')) patch.country = get('country');
    if (params.has('city')) patch.city = get('city');
    if (params.has('region')) patch.region = get('region');
    if (params.has('year')) patch.year = get('year');
    if (params.has('yearFrom')) patch.yearFrom = get('yearFrom');
    if (params.has('yearTo')) patch.yearTo = get('yearTo');
    if (params.has('displacement')) patch.displacement = get('displacement');
    if (params.has('power')) patch.power = get('power');
    if (params.has('fuel')) patch.fuel = get('fuel');
    if (params.has('transmission')) patch.transmission = get('transmission');
    if (params.has('drivetrain')) patch.drivetrain = get('drivetrain');
    if (params.has('source')) patch.source = get('source');
    if (params.has('photo')) patch.photo = get('photo');
    const nextFilters = { ...EMPTY, ...patch };
    setF(nextFilters);
    persistFilters(nextFilters);
  };
  const deleteSavedSearch = (name: string) => {
    const next = savedSearches.filter((s) => s.name !== name);
    setSavedSearches(next);
    window.localStorage.setItem('savedSearches', JSON.stringify(next));
  };
  const sortValue = SORT_OPTIONS.find((o) => o.key === sort.key && o.dir === sort.dir)?.value || 'year-asc';

  const toggleSort = (key: SortKey) => {
    setSort((prev) => (prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: key === 'price' || key === 'mileage' || key === 'power' ? 'asc' : 'asc' }));
  };

  const head = (key: SortKey, label: string, className = '') => (
    <button
      className={`${sort.key === key ? 'active' : ''} ${className}`}
      onClick={() => toggleSort(key)}
    >
      {label}
      {sort.key === key ? <span className="sort-mark">{sort.dir === 'asc' ? '▲' : '▼'}</span> : null}
    </button>
  );

  const topColors = facets.colors.filter((c) => c.count > 0).slice(0, 12);
  const topSimpleColors = (facets.colorsSimple || []).filter((c) => c.count > 0);
  const countryOptions = reference.countries.filter(
    (c) => facets.countries.some((f) => f.country === c.name),
  );
  const regionOptions = useMemo(() => {
    let pool = cars;
    if (f.country === CIS_VALUE) pool = cars.filter((c) => cisCountries.includes(c.country || ''));
    else if (f.country) pool = cars.filter((c) => c.country === f.country);
    return Array.from(new Set(pool.map((c) => c.region).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b, 'ru'));
  }, [cars, f.country, cisCountries]);
  const cityOptions = useMemo(() => {
    let pool = cars;
    if (f.region) pool = cars.filter((c) => c.region === f.region);
    else if (f.country === CIS_VALUE) pool = cars.filter((c) => cisCountries.includes(c.country || ''));
    else if (f.country) pool = cars.filter((c) => c.country === f.country);
    return Array.from(new Set(pool.map((c) => c.city).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b, 'ru'));
  }, [cars, f.region, f.country, cisCountries]);

  const BULK_FIELDS: { key: string; label: string; kind: string }[] = [
    { key: 'series', label: 'Серия', kind: 'select' },
    { key: 'year', label: 'Год выпуска', kind: 'number' },
    { key: 'body', label: 'Кузов', kind: 'datalist' },
    { key: 'doors', label: 'Двери', kind: 'number' },
    { key: 'build_date', label: 'Дата выпуска', kind: 'text' },
    { key: 'engine_code', label: 'Код мотора', kind: 'datalist' },
    { key: 'engine_label', label: 'Обозначение мотора', kind: 'text' },
    { key: 'displacement', label: 'Объём, см³', kind: 'number' },
    { key: 'power', label: 'Мощность, л.с.', kind: 'number' },
    { key: 'fuel', label: 'Топливо', kind: 'select' },
    { key: 'transmission', label: 'КПП', kind: 'datalist' },
    { key: 'drivetrain', label: 'Привод', kind: 'text' },
    { key: 'color_name', label: 'Заводской цвет', kind: 'datalist' },
    { key: 'color_hex', label: 'Оттенок (hex)', kind: 'text' },
    { key: 'color_simple', label: 'Цвет', kind: 'datalist' },
    { key: 'country', label: 'Страна', kind: 'datalist' },
    { key: 'city', label: 'Город', kind: 'datalist' },
    { key: 'price', label: 'Цена', kind: 'number' },
    { key: 'currency', label: 'Валюта', kind: 'select' },
    { key: 'mileage', label: 'Пробег, км', kind: 'number' },
    { key: 'status', label: 'Состояние', kind: 'datalist' },
    { key: 'source', label: 'Источник', kind: 'datalist' },
    { key: 'source_url', label: 'Ссылка на объявление', kind: 'text' },
    { key: 'vin', label: 'VIN', kind: 'text' },
    { key: 'plate', label: 'Гос. номер', kind: 'text' },
    { key: 'owner', label: 'Владелец', kind: 'text' },
    { key: 'notes', label: 'Примечания', kind: 'text' },
    { key: 'features', label: 'Опции (через ;)', kind: 'text' },
    { key: 'demo', label: 'Демо-запись', kind: 'select' },
  ];

  const bulkOptions = (() => {
    switch (bulkField) {
      case 'series': return [{ value: 'E1', label: 'E1' }, { value: 'E2', label: 'E2' }];
      case 'body': return reference.bodies.map((b) => ({ value: b.key, label: b.label }));
      case 'fuel': return [{ value: 'petrol', label: 'бензин' }, { value: 'diesel', label: 'дизель' }];
      case 'transmission': return reference.transmissions.map((t) => ({ value: t.key, label: t.label }));
      case 'color_name': return facets.colors.map((c) => ({ value: c.name, label: c.name }));
      case 'color_simple': return (facets.colorsSimple || []).map((c) => ({ value: c.name, label: c.name }));
      case 'country': return reference.countries.map((c) => ({ value: c.name, label: c.name }));
      case 'city': return cityOptions.map((c) => ({ value: c, label: c }));
      case 'status': return reference.statuses.map((s) => ({ value: s.key, label: s.label }));
      case 'source': return reference.sources.map((s) => ({ value: s.key, label: s.label }));
      case 'currency': return [{ value: 'EUR', label: 'EUR' }, { value: 'USD', label: 'USD' }, { value: 'RUB', label: 'RUB' }];
      case 'engine_code': return reference.engines.map((e) => ({ value: e.code, label: `${e.label} — ${e.ps} л.с.` }));
      case 'demo': return [{ value: 'true', label: 'да' }, { value: 'false', label: 'нет' }];
      default: return [];
    }
  })();

  const isNumberField = ['year', 'doors', 'displacement', 'power', 'price', 'mileage'].includes(bulkField);

  const [bulkUndo, setBulkUndo] = useState<null | { ids: string[]; fields: string[]; prev: Record<string, Record<string, any>>; batchId?: string }>(null);
  const [batches, setBatches] = useState<{ id: string; ts: string; changes: number; cars: number; fields: string[]; pending: number; reverted: boolean }[]>([]);
  const loadBatches = () => api.batches().then((r) => setBatches(r.batches || [])).catch(() => {});
  useEffect(() => { loadBatches(); }, []);

  // Сохранять снимок массовой правки в sessionStorage, чтобы отмена переживала перезагрузку страницы.
  useEffect(() => {
    try {
      if (bulkUndo) {
        window.sessionStorage.setItem('bulkUndo', JSON.stringify(bulkUndo));
      } else {
        window.sessionStorage.removeItem('bulkUndo');
      }
    } catch { /* ignore */ }
  }, [bulkUndo]);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem('bulkUndo');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.ids)) setBulkUndo(parsed);
      }
    } catch { /* ignore */ }
  }, []);

  const undoBulk = async () => {
    if (!bulkUndo) return;
    setBulkBusy(true);
    let ok = 0, fail = 0;
    if (bulkUndo.batchId) {
      try {
        const r = await api.revertBatch(bulkUndo.batchId);
        ok = r.revertedCars;
        toast?.(`Отменено ${ok} машин (${r.revertedFields} полей)`);
      } catch (e: any) {
        fail = 1;
        toast?.(e.message, 'error');
      }
    } else {
      for (const id of bulkUndo.ids) {
        const snap = bulkUndo.prev[id];
        if (!snap) continue;
        const patch: Record<string, any> = {};
        for (const fld of bulkUndo.fields) {
          patch[fld] = snap[fld];
        }
        try {
          await api.updateCar(id, patch);
          ok++;
        } catch {
          fail++;
        }
      }
      toast?.(fail ? `Отменено ${ok}, ошибок ${fail}` : `Отменено ${ok} машин`, fail ? 'error' : 'ok');
    }
    setBulkBusy(false);
    setBulkUndo(null);
    loadBatches();
    reload?.();
  };

  return (
    <>
      <section className="hero">
        <div className="wrap hero-grid">
          <div className="hero-copy">
            <div className="eyebrow">Открытый реестр · 1977 — 1986 · кузова, моторы, судьбы</div>
            <h1 className="hero-title">
              Opel<br />Rekord <em>E</em>
            </h1>
            <p className="hero-lede">
              Все известные экземпляры одного семейства: от ранних двухдверок E1 до последних
              универсалов E2. Происхождение, двигатель, цвет, пробег, цена и фотографии — с
              историей каждого изменения записи.
            </p>
            <div className="hero-actions">
              <button className="btn btn--primary" onClick={onAdd}>Добавить экземпляр</button>
              <a className="btn btn--ghost" href="#/sync">Источники и обновление</a>
            </div>
          </div>

        </div>
      </section>

      <div className="wrap">
        <div className="statstrip">
          <div className="stat">
            <div className="stat-value">{stats.total}</div>
            <div className="stat-label">записей в реестре</div>
          </div>
          <div className="stat">
            <div className="stat-value">
              {stats.bySeries.E1 ?? 0}<small> / {stats.bySeries.E2 ?? 0}</small>
            </div>
            <div className="stat-label">E1 / E2</div>
          </div>
          <div className="stat">
            <div className="stat-value">{cisCars}</div>
            <div className="stat-label">в России и СНГ</div>
          </div>
          <div className="stat">
            <div className="stat-value">{stats.photos}</div>
            <div className="stat-label">фотографий</div>
          </div>
          <div className="stat">
            <div className="stat-value">
              {stats.yearMin ?? '—'}<small>–{stats.yearMax ?? '—'}</small>
            </div>
            <div className="stat-label">годы выпуска</div>
          </div>
          <div className="stat">
            <div className="stat-value">{stats.bySource.length}</div>
            <div className="stat-label">источников данных</div>
          </div>
        </div>
      </div>

      <section className="filters">
        <div className="wrap">
          <div className="filter-row">
            <div className="field filter-search">
              <label>Поиск по реестру</label>
              <div className="search-field">
                <input
                  type="search"
                  value={f.q}
                  onChange={(e) => set({ q: e.target.value })}
                  placeholder="номер, город, VIN, примечание…"
                  aria-label="Поиск"
                />
              </div>
            </div>
            <div className="field">
              <label>Серия</label>
              <select value={f.series} onChange={(e) => set({ series: e.target.value })}>
                <option value="">Все</option>
                <option value="E1">E1 · 1977–82</option>
                <option value="E2">E2 · 1982–86</option>
              </select>
            </div>
            <div className="field">
              <label>Кузов</label>
              <select value={f.body} onChange={(e) => set({ body: e.target.value })}>
                <option value="">Любой</option>
                {reference.bodies.map((b) => (
                  <option key={b.key} value={b.key}>{b.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Двигатель</label>
              <select value={f.engine} onChange={(e) => set({ engine: e.target.value })}>
                <option value="">Любой</option>
                {facets.engines.map((e) => (
                  <option key={e.label} value={e.label ?? ''}>
                    {e.label} ({e.count})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Заводской цвет</label>
              <select value={f.color} onChange={(e) => set({ color: e.target.value })}>
                <option value="">Любой</option>
                {facets.colors.map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.count})</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Цвет</label>
              <select value={f.colorSimple} onChange={(e) => set({ colorSimple: e.target.value })}>
                <option value="">Любой</option>
                {(facets.colorsSimple || []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.count})</option>
                ))}
              </select>
            </div>
            <div className="field filter-status">
              <label>Состояние</label>
              <select value={f.status} onChange={(e) => set({ status: e.target.value })}>
                <option value="">Любое</option>
                {reference.statuses.map((s) => (
                  <option key={s.key} value={s.key}>{s.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Год от</label>
              <input
                type="number" min={1977} max={1987} value={f.yearFrom}
                onChange={(e) => set({ yearFrom: e.target.value })} placeholder="1977"
              />
            </div>
            <div className="field">
              <label>Год до</label>
              <input
                type="number" min={1977} max={1987} value={f.yearTo}
                onChange={(e) => set({ yearTo: e.target.value })} placeholder="1986"
              />
            </div>
            <div className="field">
              <label>Страна</label>
              <select value={f.country} onChange={(e) => set({ country: e.target.value })}>
                <option value="">Все страны</option>
                <option value={CIS_VALUE}>Россия и СНГ ({cisCars})</option>
                {countryOptions.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Регион</label>
              <select value={f.region} onChange={(e) => set({ region: e.target.value })}>
                <option value="">Все регионы</option>
                {regionOptions.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Фото</label>
              <select value={f.photo} onChange={(e) => set({ photo: e.target.value })}>
                <option value="">Все</option>
                <option value="with">С фото</option>
                <option value="without">Без фото</option>
              </select>
            </div>
          </div>
          <div className="filters-extra">
            <button
              className={`chip-filter ${f.country === CIS_VALUE ? 'active' : ''}`}
              onClick={() => set({ country: f.country === CIS_VALUE ? '' : CIS_VALUE })}
            >
              Россия и СНГ
              <span style={{ opacity: 0.55 }}>{cisCars}</span>
            </button>
            <button
              className={`chip-filter ${f.photo === 'with' ? 'active' : ''}`}
              onClick={() => set({ photo: f.photo === 'with' ? '' : 'with' })}
            >
              С фото
              <span style={{ opacity: 0.55 }}>{withPhotos}</span>
            </button>
            <button
              className={`chip-filter ${f.photo === 'without' ? 'active' : ''}`}
              onClick={() => set({ photo: f.photo === 'without' ? '' : 'without' })}
            >
              Без фото
              <span style={{ opacity: 0.55 }}>{withoutPhotos}</span>
            </button>
            {topColors.map((c) => (
              <button
                key={c.name}
                className={`chip-filter ${f.color === c.name ? 'active' : ''}`}
                onClick={() => set({ color: f.color === c.name ? '' : c.name })}
              >
                <Swatch hex={c.hex} name={c.name} />
                {c.name}
                <span style={{ opacity: 0.55 }}>{c.count}</span>
              </button>
            ))}
            {topSimpleColors.map((c) => (
              <button
                key={`simple-${c.name}`}
                className={`chip-filter ${f.colorSimple === c.name ? 'active' : ''}`}
                onClick={() => set({ colorSimple: f.colorSimple === c.name ? '' : c.name })}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Swatch hex={c.hex || simpleColorHex(c.name)} name={c.name} />
                {c.name}
                <span style={{ opacity: 0.55 }}>{c.count}</span>
              </button>
            ))}
            {sourceOptions.map((s) => {
              const active = f.sources.includes(s.key);
              return (
                <button
                  key={s.key}
                  className={`chip-filter ${active ? 'active' : ''}`}
                  onClick={() =>
                    set({
                      sources: active
                        ? f.sources.filter((x) => x !== s.key)
                        : [...f.sources, s.key],
                    })
                  }
                  title={s.site}
                >
                  {s.label}
                  <span style={{ opacity: 0.55 }}>{sourceCounts[s.key]}</span>
                </button>
              );
            })}
            {f.sources.length > 1 ? (
              <span style={{ fontSize: 12, opacity: 0.6, alignSelf: 'center' }}>
                источники: выбрано {f.sources.length} — машины, у которых есть все выбранные
              </span>
            ) : null}
            {activeFilters > 0 ? (
              <button className="reset-link" onClick={resetFilters}>
                сбросить фильтры ({activeFilters})
              </button>
            ) : null}
            <button className="btn btn--sm btn--ghost" onClick={saveCurrentSearch} style={{ marginLeft: 8 }}>
              Сохранить фильтр
            </button>
            {savedSearches.map((s) => (
              <span key={s.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 6 }}>
                <button className="btn btn--sm btn--ghost" onClick={() => applySavedSearch(s.query)}>{s.name}</button>
                <button className="btn btn--sm btn--ghost" onClick={() => deleteSavedSearch(s.name)} style={{ padding: '0 4px' }}>×</button>
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="wrap registry">
        {bulkUndo ? (
          <div className="bulk-bar" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 12px', marginBottom: 12, border: '1px solid var(--line-strong)', borderRadius: 4, background: 'rgba(200, 180, 120, 0.15)' }}>
            <span className="mono" style={{ fontSize: 12 }}>Изменено {bulkUndo.ids.length} машин. Отменить?</span>
            <button className="btn btn--primary btn--sm" onClick={undoBulk} disabled={bulkBusy}>
              {bulkBusy ? 'Отмена…' : 'Отменить изменения'}
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setBulkUndo(null)} disabled={bulkBusy}>Закрыть</button>
          </div>
        ) : null}
        {selected.size > 0 ? (
          <div className="bulk-bar" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 12px', marginBottom: 12, border: '1px solid var(--line-strong)', borderRadius: 4, background: 'rgba(25,24,23,0.04)' }}>
            <span className="mono" style={{ fontSize: 12 }}>Выбрано: {selected.size}</span>
            <button className="btn btn--primary btn--sm" onClick={() => setBulkOpen(true)}>Изменить атрибут</button>
            <button className="btn btn--ghost btn--sm" onClick={() => setSelected(new Set())}>Снять выделение</button>
          </div>
        ) : null}
        <div className="toolbar">
          <span className="result-count">
            Показано <b>{filtered.length}</b> из {cars.length}
          </span>
          <div className="toolbar-right">
            <select
              value={sortValue}
              aria-label="Сортировка"
              style={{ width: 190 }}
              onChange={(e) => {
                const opt = SORT_OPTIONS.find((o) => o.value === e.target.value);
                if (opt) setSort({ key: opt.key, dir: opt.dir });
              }}
            >
              {SORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <div className="view-toggle">
              <button className={view === 'table' ? 'active' : ''} onClick={() => setView('table')}>Список</button>
              <button className={view === 'grid' ? 'active' : ''} onClick={() => setView('grid')}>Плитка</button>
            </div>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="empty-state">
            <h3>Ничего не найдено</h3>
            <p>Под текущие фильтры не подходит ни одна запись. Сбросьте условия или добавьте машину в реестр.</p>
            <button className="btn" onClick={resetFilters}>Сбросить фильтры</button>
          </div>
        ) : view === 'table' ? (
          <div className="table">
            <div className="table-head">
              <label className="row-check" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={filtered.length > 0 && filtered.every((c) => selected.has(c.id))}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        filtered.forEach((c) => next.add(c.id));
                        return next;
                      });
                    } else {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        filtered.forEach((c) => next.delete(c.id));
                        return next;
                      });
                    }
                  }}
                  aria-label="Выбрать все видимые"
                />
              </label>
              {head('registry_no', 'Реестр №')}
              <span>Фото</span>
              {head('year', 'Год')}
              {head('body', 'Кузов')}
              {head('engine_label', 'Двигатель')}
              {head('power', 'Мощн.')}
              {head('color_name', 'Заводской цвет')}
              {head('mileage', 'Пробег', 'col-mileage')}
              {head('status', 'Состояние')}
              {head('price', 'Цена')}
            </div>
            {filtered.map((car) => (
              <div
                key={car.id}
                className="table-row"
                role="button"
                tabIndex={0}
                onClick={() => go(`#/car/${car.id}`)}
                onKeyDown={(e) => { if (e.key === 'Enter') go(`#/car/${car.id}`); }}
              >
                <label className="row-check" onClick={(e) => e.stopPropagation()} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <input
                    type="checkbox"
                    checked={selected.has(car.id)}
                    onChange={(e) => {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(car.id); else next.delete(car.id);
                        return next;
                      });
                    }}
                    aria-label={`Выбрать ${car.registry_no}`}
                  />
                </label>
                <div className="row-reg">
                  <b>{car.registry_no}</b>
                  {car.demo ? 'пример' : (car.sources && car.sources.length > 1
                    ? car.sources.map((s) => SOURCE_LABELS[s] || s).join(' + ')
                    : (SOURCE_LABELS[car.source] || car.source))}
                </div>
                <div className="row-thumb-wrap">
                  {car.photos[0] ? (
                    <img className="row-thumb" src={car.photos[0].url} alt="" loading="lazy" />
                  ) : (
                    <div className="row-thumb row-thumb--empty">нет фото</div>
                  )}
                </div>
                <div className="row-year">{car.year}</div>
                <div className="row-body">
                  {BODY_LABELS[car.body] || car.body}
                  <small>{car.series} · {car.doors ? `${car.doors} двери` : '—'}</small>
                </div>
                <div className="row-engine">
                  {car.engine_label || '—'}
                  <small>{car.displacement ? `${fmtNumber(car.displacement)} см³` : 'объём н/д'}</small>
                </div>
                <div className="row-power">
                  {car.power ? `${car.power}` : '—'}
                  <small>л.с.</small>
                </div>
                <div className="row-color">
                  <Swatch hex={car.color_hex} name={car.color_name} />
                  <span>{car.color_name || '—'}</span>
                </div>
                <div className="row-mileage col-mileage">{car.mileage ? fmtKm(car.mileage) : '—'}</div>
                <div className="row-status-cell">
                  <StatusChip status={car.status} />
                </div>
                <div className={`row-price ${car.price === null ? 'row-price--empty' : ''}`}>
                  {car.price === null ? 'цена не указана' : fmtPrice(car)}
                  <small>{car.city || car.country || '—'}</small>
                </div>
                <div className="row-meta">
                  <SeriesChip series={car.series} />
                  <span className="mono" style={{ fontSize: 10 }}>{car.engine_label} · {car.power ?? '—'} л.с.</span>
                  <StatusChip status={car.status} />
                </div>
                              </div>
            ))}
          </div>
        ) : (
          <div className="cards">
            {filtered.map((car) => (
              <div key={car.id} className="card" style={{ position: 'relative' }}>
                <label className="card-check" onClick={(e) => e.stopPropagation()} style={{ position: 'absolute', top: 8, left: 8, zIndex: 2, background: 'rgba(255,255,255,0.85)', borderRadius: 2, padding: 2, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={selected.has(car.id)}
                    onChange={(e) => {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(car.id); else next.delete(car.id);
                        return next;
                      });
                    }}
                    aria-label={`Выбрать ${car.registry_no}`}
                  />
                </label>
                <button className="card" style={{ width: '100%', textAlign: 'left' }} onClick={() => go(`#/car/${car.id}`)}>
                <div className="card-media">
                  {car.photos[0] ? (
                    <img src={photoSrc(car.photos[0].url)} alt="" loading="lazy" />
                  ) : (
                    <div className="row-thumb--empty" style={{ width: '100%', height: '100%' }}>нет фото</div>
                  )}
                  <span className={`chip card-series ${car.series === 'E1' ? 'chip--e1' : 'chip--e2'}`}>
                    {car.series}
                  </span>
                  {car.photos.length > 1 ? (
                    <span className="card-photos">{car.photos.length} фото</span>
                  ) : null}
                </div>
                <div className="card-body">
                  <div className="card-year">
                    <span>{car.registry_no}</span>
                    <span>{car.demo ? 'пример' : (car.sources && car.sources.length > 1
                      ? car.sources.map((s) => SOURCE_LABELS[s] || s).join(' + ')
                      : (SOURCE_LABELS[car.source] || car.source))}</span>
                  </div>
                  <div className="card-title">
                    {car.year} · {BODY_SHORT[car.body] || car.body}
                  </div>
                  <div className="card-specs">
                    <span className="chip">{car.engine_label || 'мотор н/д'}</span>
                    {car.power ? <span className="chip">{car.power} л.с.</span> : null}
                    {car.transmission ? <span className="chip">{TRANSMISSION_LABELS[car.transmission] || car.transmission}</span> : null}
                  </div>
                  <div className="card-foot">
                    <span className="row-color" style={{ fontSize: 11.5 }}>
                      <Swatch hex={car.color_hex} name={car.color_name} />
                      <span>{car.color_name || '—'}</span>
                    </span>
                    <span className={`card-price ${car.price === null ? 'card-price--empty' : ''}`}>
                      {car.price === null ? 'без цены' : fmtPrice(car)}
                    </span>
                  </div>
                </div>
              </button>
              </div>
            ))}
          </div>
        )}

        <div className="toolbar" style={{ marginTop: 24 }}>
          <span className="result-count">
            Последнее обновление базы: {fmtDate(stats.lastUpdated)}
          </span>
          <div className="toolbar-right">
            <a className="btn btn--ghost btn--sm" href="#/sync">Обновить базу</a>
          </div>
        </div>
      </section>

      {bulkOpen ? (
        <div className="lightbox" onClick={() => !bulkBusy && setBulkOpen(false)}>
          <div className="bulk-modal" onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 6, padding: 20, width: 420, maxWidth: '90vw' }}>
            <h3 style={{ marginTop: 0 }}>Групповое изменение</h3>
            <p className="muted" style={{ fontSize: 12 }}>Применится к {selected.size} выбранным машинам.</p>
            <div className="field" style={{ marginBottom: 12 }}>
              <label>Атрибут</label>
              <select value={bulkField} onChange={(e) => { setBulkField(e.target.value); setBulkValue(''); }}>
                {BULK_FIELDS.map((bf) => (
                  <option key={bf.key} value={bf.key}>{bf.label}</option>
                ))}
              </select>
            </div>
            <div className="field" style={{ marginBottom: 16 }}>
              <label>Новое значение</label>
              {bulkField === 'demo' ? (
                <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">— выберите —</option>
                  <option value="true">да</option>
                  <option value="false">нет</option>
                </select>
              ) : bulkField === 'fuel' ? (
                <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">— выберите —</option>
                  <option value="petrol">бензин</option>
                  <option value="diesel">дизель</option>
                </select>
              ) : bulkField === 'series' ? (
                <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">— выберите —</option>
                  <option value="E1">E1</option>
                  <option value="E2">E2</option>
                </select>
              ) : bulkField === 'currency' ? (
                <select value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">— выберите —</option>
                  <option value="EUR">EUR</option>
                  <option value="USD">USD</option>
                  <option value="RUB">RUB</option>
                </select>
              ) : bulkOptions.length ? (
                <>
                  <input
                    list={`bulk-${bulkField}`}
                    value={bulkValue}
                    onChange={(e) => setBulkValue(e.target.value)}
                    placeholder="выберите или введите своё…"
                    type={isNumberField ? 'number' : 'text'}
                  />
                  <datalist id={`bulk-${bulkField}`}>
                    {bulkOptions.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </datalist>
                </>
              ) : (
                <input
                  type={isNumberField ? 'number' : 'text'}
                  value={bulkValue}
                  onChange={(e) => setBulkValue(e.target.value)}
                  placeholder="значение"
                />
              )}
            </div>
            <div className="button-row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn--ghost btn--sm" onClick={() => setBulkOpen(false)} disabled={bulkBusy}>Отмена</button>
              <button
                className="btn btn--primary btn--sm"
                disabled={bulkBusy || !bulkValue.trim()}
                onClick={async () => {
                  setBulkBusy(true);
                  const ids = Array.from(selected);
                  const batchId = crypto.randomUUID();
                  const trimmed = bulkValue.trim();
                  // Снимок предыдущих значений для отмены.
                  const prev: Record<string, Record<string, any>> = {};
                  const fieldsToUndo: string[] = [bulkField];
                  // Производные поля при смене кода мотора.
                  const derivedPatch: Record<string, any> = {};
                  if (bulkField === 'engine_code') {
                    const eng = reference.engines.find((e) => e.code === trimmed);
                    if (eng) {
                      derivedPatch.engine_label = eng.label;
                      derivedPatch.displacement = eng.cc;
                      derivedPatch.power = eng.ps;
                      derivedPatch.fuel = eng.fuel;
                      fieldsToUndo.push('engine_label', 'displacement', 'power', 'fuel');
                    }
                  }
                  const coerce = (v: string) => {
                    if (isNumberField) return v === '' ? null : Number(v);
                    if (bulkField === 'demo') return v === 'true';
                    if (bulkField === 'features') return v.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
                    return v;
                  };
                  const value = coerce(trimmed);
                  const patch: Record<string, any> = { [bulkField]: value, ...derivedPatch };

                  for (const id of ids) {
                    const c = cars.find((x) => x.id === id);
                    if (c) {
                      const snap: Record<string, any> = {};
                      for (const fld of fieldsToUndo) {
                        snap[fld] = (c as any)[fld];
                      }
                      prev[id] = snap;
                    }
                  }

                  let ok = 0, fail = 0;
                  for (const id of ids) {
                    try {
                      await api.updateCar(id, patch, batchId);
                      ok++;
                    } catch {
                      fail++;
                    }
                  }
                  setBulkBusy(false);
                  setBulkOpen(false);
                  setSelected(new Set());
                  if (ok > 0) {
                    setBulkUndo({ ids, fields: fieldsToUndo, prev, batchId });
                    loadBatches();
                  }
                  toast?.(fail ? `Обновлено ${ok}, ошибок ${fail}` : `Обновлено ${ok} машин`, fail ? 'error' : 'ok');
                  reload?.();
                }}
              >
                {bulkBusy ? 'Применение…' : 'Применить'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {batches.length ? (
        <div className="wrap" style={{ paddingTop: 0 }}>
          <div className="panel" style={{ marginTop: 12 }}>
            <div className="panel-head">
              <h2>Массовые правки (откат по пакету)</h2>
              <button className="btn btn--sm btn--ghost" onClick={loadBatches}>Обновить</button>
            </div>
            <div className="panel-body">
              <div className="run-list">
                {batches.slice(0, 8).map((b) => (
                  <div className="run-row" key={b.id} style={{ gridTemplateColumns: '1fr 120px' }}>
                    <span className="mono" style={{ fontSize: 11 }}>
                      {new Date(b.ts).toLocaleString('ru-RU')} · {b.cars} машин · {b.fields.join(', ')}
                      {b.reverted ? ' · отменено' : ''}
                    </span>
                    {!b.reverted ? (
                      <button
                        className="btn btn--sm btn--ghost"
                        onClick={async () => {
                          if (!window.confirm('Отменить этот пакет массовых правок?')) return;
                          try {
                            const r = await api.revertBatch(b.id);
                            toast?.(`Отменено ${r.revertedCars} машин`);
                            loadBatches();
                            reload?.();
                          } catch (e: any) {
                            toast?.(e.message, 'error');
                          }
                        }}
                      >
                        Отменить
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
