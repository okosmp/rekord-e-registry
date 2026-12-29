import { useEffect, useRef, useState } from 'react';
import type { Car } from '../types';
import { BODY_LABELS } from '../lib/format';

const COUNTRY_CENTERS: Record<string, [number, number]> = {
  'Россия': [61.5, 105.3],
  'Беларусь': [53.9, 27.6],
  'Украина': [48.4, 31.2],
  'Казахстан': [48.0, 66.9],
  'Армения': [40.1, 45.0],
  'Азербайджан': [40.1, 47.6],
  'Молдова': [47.4, 28.4],
  'Узбекистан': [41.4, 64.6],
  'Кыргызстан': [41.2, 74.8],
  'Таджикистан': [38.9, 71.3],
  'Туркменистан': [38.9, 59.6],
  'Грузия': [42.3, 43.4],
};

const CITY_COORDS: Record<string, [number, number]> = {
  'г. Минск': [53.9, 27.6],
  'Минск': [53.9, 27.6],
  'Москва': [55.75, 37.62],
  'Санкт-Петербург': [59.94, 30.31],
  'Севастополь': [44.61, 33.52],
  'у': [48.4, 31.2],
};

const scriptPromises = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  if (scriptPromises.has(src)) return scriptPromises.get(src)!;
  const p = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
    if (existing && (existing as any)._loaded) { resolve(); return; }
    const s = existing || document.createElement('script');
    s.src = src;
    s.async = true;
    const done = () => { (s as any)._loaded = true; resolve(); };
    s.addEventListener('load', done, { once: true });
    s.addEventListener('error', () => reject(new Error(src)), { once: true });
    if (!existing) document.head.appendChild(s);
    // Если скрипт уже загружен синхронно/кэширован.
    if ((s as any).readyState === 'complete' || (s as any)._loaded) done();
  });
  scriptPromises.set(src, p);
  return p;
}
function loadCss(href: string) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = href;
  document.head.appendChild(l);
}

export default function MapPage({ cars }: { cars: Car[] }) {
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapInstance = useRef<any>(null);
  const [regions, setRegions] = useState<Record<string, { lat: number; lon: number }>>({});
  const [cities, setCities] = useState<Record<string, { lat: number; lon: number; region: string }>>({});
  const [status, setStatus] = useState('Загрузка карты…');

  useEffect(() => {
    fetch('/regions-ru.json')
      .then((r) => r.json())
      .then((d) => setRegions(d || {}))
      .catch(() => setRegions({}));
    fetch('/cities-ru.json')
      .then((r) => r.json())
      .then((d) => setCities(d || {}))
      .catch(() => setCities({}));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      if (!mapRef.current) return;
      loadCss('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css');
      await loadScript('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
      await new Promise<void>((resolve) => {
        const t = setInterval(() => { if ((window as any).L) { clearInterval(t); resolve(); } }, 50);
        setTimeout(() => { clearInterval(t); resolve(); }, 5000);
      });
      await loadScript('https://unpkg.com/leaflet.heat@0.2.0/dist/leaflet-heat.js');
      await new Promise<void>((resolve) => {
        const t = setInterval(() => { if ((window as any).L?.heatLayer) { clearInterval(t); resolve(); } }, 50);
        setTimeout(() => { clearInterval(t); resolve(); }, 5000);
      });
      if (cancelled || !mapRef.current) return;
      const L = (window as any).L;
      if (!L) { setStatus('Не удалось загрузить Leaflet'); return; }

      if (mapInstance.current) {
        mapInstance.current.remove();
        mapInstance.current = null;
      }

      const map = L.map(mapRef.current).setView([55, 60], 3);
      mapInstance.current = map;
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap',
        maxZoom: 18,
      }).addTo(map);

      // Координаты точек.
      const points: [number, number, number][] = [];
      const cityCounts = new Map<string, number>();
      for (const c of cars) {
        let coord: [number, number] | null = null;
        const cityInfo = c.city ? cities[c.city] : null;
        if (cityInfo && cityInfo.lat != null && cityInfo.lon != null) {
          coord = [cityInfo.lat, cityInfo.lon];
        } else if (c.city && regions[c.city]) {
          coord = [regions[c.city].lat, regions[c.city].lon];
        } else if (c.city && CITY_COORDS[c.city]) {
          coord = CITY_COORDS[c.city];
        } else if (c.region && cities[c.region] && cities[c.region].lat != null) {
          coord = [cities[c.region].lat, cities[c.region].lon];
        } else if (c.region && regions[c.region]) {
          coord = [regions[c.region].lat, regions[c.region].lon];
        } else if (c.country && COUNTRY_CENTERS[c.country]) {
          const base = COUNTRY_CENTERS[c.country];
          // Небольшой разброс, чтобы точки не сливались в одну.
          coord = [base[0] + (Math.random() - 0.5) * 2.5, base[1] + (Math.random() - 0.5) * 4];
        }
        if (coord) {
          points.push([coord[0], coord[1], 1]);
          const key = c.city || c.country || 'Без места';
          cityCounts.set(key, (cityCounts.get(key) || 0) + 1);
        }
      }

      if (points.length) {
        (L as any).heatLayer(points, {
          radius: 25,
          blur: 18,
          maxZoom: 8,
          max: 1.0,
          gradient: { 0.2: '#f4f1e9', 0.4: '#d8a84a', 0.6: '#b0442b', 0.8: '#8f3320', 1.0: '#1c1b19' },
        }).addTo(map);
      }

      // Маркеры с количеством для крупных групп.
      for (const [name, count] of cityCounts) {
        if (count < 5) continue;
        let coord: [number, number] | null = null;
        if (cities[name] && cities[name].lat != null) coord = [cities[name].lat, cities[name].lon];
        else if (regions[name]) coord = [regions[name].lat, regions[name].lon];
        else if (CITY_COORDS[name]) coord = CITY_COORDS[name];
        else if (COUNTRY_CENTERS[name]) coord = COUNTRY_CENTERS[name];
        if (!coord) continue;
        const marker = L.circleMarker(coord, {
          radius: Math.min(6 + Math.sqrt(count), 26),
          color: '#b0442b',
          fillColor: '#b0442b',
          fillOpacity: 0.35,
          weight: 1,
        }).addTo(map);
        marker.bindPopup(`<b>${name}</b><br/>${count} записей`);
      }

      setStatus(`Показано точек: ${points.length} из ${cars.length}`);
    }
    init().catch((e) => setStatus('Ошибка карты: ' + (e?.message || e)));
    return () => {
      cancelled = true;
      if (mapInstance.current) {
        mapInstance.current.remove();
        mapInstance.current = null;
      }
    };
  }, [cars, regions, cities]);

  // Иерархия: страна -> регион -> город. Регион объединяет города внутри него,
  // а страна объединяет регионы — так структура читается как дерево.
  const countryGroups = new Map<string, Map<string, { count: number; cities: Map<string, number> }>>();
  for (const c of cars) {
    const country = (c.country && c.country.trim()) ? c.country.trim() : 'Без страны';
    const region = (c.region && c.region.trim()) ? c.region.trim() : (c.country || 'Без региона');
    // Город показываем только если он реально задан — иначе не дублируем регион как «город».
    const city = (c.city && c.city.trim()) ? c.city.trim() : null;
    if (!countryGroups.has(country)) countryGroups.set(country, new Map());
    const regions = countryGroups.get(country)!;
    if (!regions.has(region)) regions.set(region, { count: 0, cities: new Map() });
    const g = regions.get(region)!;
    g.count += 1;
    if (city) g.cities.set(city, (g.cities.get(city) || 0) + 1);
  }
  const countryRows = Array.from(countryGroups.entries())
    .map(([country, regions]) => ({
      country,
      count: Array.from(regions.values()).reduce((s, g) => s + g.count, 0),
      regions: Array.from(regions.entries())
        .map(([region, g]) => ({
          region,
          count: g.count,
          cities: Array.from(g.cities.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru')),
        }))
        .sort((a, b) => b.count - a.count || a.region.localeCompare(b.region, 'ru')),
    }))
    .sort((a, b) => b.count - a.count || a.country.localeCompare(b.country, 'ru'));

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">География реестра</div>
        <h1>Карта мест</h1>
        <p>Тепловая карта {cars.length} записей по городам и странам. Клик по кружку показывает количество записей; список ниже ведёт в реестр с фильтром.</p>
      </div>

      <div style={{ paddingTop: 20 }}>
        <div ref={mapRef} style={{ height: 520, width: '100%', border: '1px solid var(--line-strong)', background: 'var(--paper-2)' }} />
        <div className="mono muted" style={{ fontSize: 11, marginTop: 8 }}>{status}</div>
      </div>

      <div style={{ paddingTop: 24 }}>
        {countryRows.slice(0, 40).map((cg) => (
          <div key={cg.country} className="panel" style={{ marginBottom: 12, padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
              <a
                href={`#/registry?country=${encodeURIComponent(cg.country)}`}
                style={{ fontSize: 15, fontWeight: 700, textDecoration: 'none', color: 'inherit' }}
              >
                {cg.country}
              </a>
              <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>{cg.count}</span>
            </div>
            {cg.regions.slice(0, 20).map((rg) => (
              <div key={rg.region} style={{ marginBottom: 8, paddingLeft: 12, borderLeft: '2px solid var(--line-strong)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                  <a
                    href={`#/registry?region=${encodeURIComponent(rg.region)}`}
                    style={{ fontSize: 13, fontWeight: 600, textDecoration: 'none', color: 'inherit' }}
                  >
                    {rg.region}
                  </a>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{rg.count}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {rg.cities.slice(0, 12).map(([city, n]) => (
                    <a
                      key={city}
                      href={`#/registry?city=${encodeURIComponent(city)}`}
                      className="chip-filter"
                      style={{ fontSize: 10 }}
                    >
                      {city} <span style={{ opacity: 0.55 }}>{n}</span>
                    </a>
                  ))}
                  {rg.cities.length > 12 ? (
                    <span className="mono muted" style={{ fontSize: 10, alignSelf: 'center' }}>+{rg.cities.length - 12}</span>
                  ) : null}
                </div>
              </div>
            ))}
            {cg.regions.length > 20 ? (
              <span className="mono muted" style={{ fontSize: 11, paddingLeft: 12 }}>+{cg.regions.length - 20} регионов</span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
