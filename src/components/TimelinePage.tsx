import type { Car } from '../types';
import { BODY_LABELS } from '../lib/format';
import { SeriesChip } from './ui';
import { photoSrc } from '../lib/photoUrl';

export default function TimelinePage({ cars }: { cars: Car[] }) {
  const byYear = new Map<number, Car[]>();
  for (const c of cars) {
    const list = byYear.get(c.year) || [];
    list.push(c);
    byYear.set(c.year, list);
  }
  const years = Array.from(byYear.keys()).sort((a, b) => a - b);

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">Хронология</div>
        <h1>Лента по годам</h1>
        <p>Все {cars.length} записей реестра, сгруппированные по году выпуска. Нажмите на год — откроется реестр с фильтром по этому году.</p>
      </div>

      <div style={{ paddingTop: 24, display: 'flex', flexDirection: 'column', gap: 32 }}>
        {years.map((y) => {
          const list = byYear.get(y) || [];
          return (
            <section key={y} style={{ borderTop: '1px solid var(--ink)', paddingTop: 16 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
                <a href={`#/registry?year=${y}`} style={{ textDecoration: 'none' }}>
                  <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 40, textTransform: 'uppercase', lineHeight: 1 }}>{y}</h2>
                </a>
                <span className="mono muted" style={{ fontSize: 12 }}>{list.length} {list.length === 1 ? 'запись' : list.length < 5 ? 'записи' : 'записей'}</span>
              </div>
              <div className="cards" style={{ paddingTop: 4 }}>
                {list.slice(0, 6).map((c) => (
                  <a key={c.id} href={`#/car/${c.id}`} className="card" style={{ textDecoration: 'none', color: 'inherit' }}>
                    <div className="card-media">
                      {c.photos[0] ? <img src={photoSrc(c.photos[0].url)} alt="" loading="lazy" /> : <div className="row-thumb--empty" style={{ width: '100%', height: '100%' }}>нет фото</div>}
                      <span className={`chip card-series ${c.series === 'E1' ? 'chip--e1' : 'chip--e2'}`}>{c.series}</span>
                    </div>
                    <div className="card-body">
                      <div className="card-title" style={{ fontSize: 16 }}>{BODY_LABELS[c.body] || c.body}</div>
                      <div className="muted" style={{ fontSize: 11 }}>{c.engine_label || '—'} · {c.color_name || c.color_simple || '—'} · {c.city || c.country || '—'}</div>
                    </div>
                  </a>
                ))}
              </div>
              {list.length > 6 ? (
                <div style={{ marginTop: 10 }}>
                  <a className="btn btn--ghost btn--sm" href={`#/registry?year=${y}`}>Все {list.length} за {y} →</a>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
