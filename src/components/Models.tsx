import { useEffect, useState } from 'react';
import type { Archive, Facets, Reference, Stats } from '../types';
import { BODY_LABELS, FUEL_LABELS } from '../lib/format';
import { api } from '../lib/api';

const RANGE_START = 1977;
const RANGE_END = 1987;

export default function Models({ reference, stats, facets }: { reference: Reference; stats: Stats; facets: Facets }) {
  const [engineSeries, setEngineSeries] = useState<'all' | 'E1' | 'E2'>('all');
  const engines = reference.engines.filter((e) => engineSeries === 'all' || e.series.includes(engineSeries));

  const [archive, setArchive] = useState<Archive | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [archiveNote, setArchiveNote] = useState('');

  const loadArchive = () => api.archive().then(setArchive).catch(() => {});
  useEffect(() => { loadArchive(); }, []);

  const refreshArchive = async () => {
    setCollecting(true);
    setArchiveNote('');
    try {
      const res = await api.collect(['commons', 'wikipedia']);
      setArchiveNote(res.report.log.join(' · '));
      await loadArchive();
    } catch (e: any) {
      setArchiveNote(e.message || 'Сбор не удался');
    } finally {
      setCollecting(false);
    }
  };

  const seg = (from: number, to: number) => ({
    left: `${((from - RANGE_START) / (RANGE_END - RANGE_START)) * 100}%`,
    width: `${((to - from) / (RANGE_END - RANGE_START)) * 100}%`,
  });

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Справочник семейства</div>
        <h1>Модели и моторы</h1>
        <p>
          Rekord E выпускался с 1977 по 1986 год в двух сериях. Ниже — ориентиры по кузовам,
          гамме двигателей и годам выпуска, которые используются для проверки записей реестра.
        </p>
      </div>

      <div className="model-grid">
        {reference.models.map((m) => (
          <article className="model-card" key={m.code}>
            <div className="eyebrow">Серия {m.code}</div>
            <h2>{m.name}</h2>
            <div className="years">{m.years}</div>
            <p className="summary">{m.summary}</p>
            <div className="model-meta">
              <div>в реестре<b>{stats.bySeries[m.code] ?? 0}</b></div>
              <div>кузовов<b>{m.bodies.length}</b></div>
              <div>моторов<b>{m.engines.length}</b></div>
            </div>
            <div className="feature-list">
              {m.bodies.map((b) => <span className="chip" key={b}>{BODY_LABELS[b] || b}</span>)}
            </div>
            <div className="note">{m.note}</div>
          </article>
        ))}
      </div>

      <div className="timeline-bar">
        <div className="eyebrow" style={{ marginBottom: 10 }}>Хронология производства</div>
        <div className="timeline-track">
          <div className="timeline-seg e1" style={seg(1977, 1982.75)}>E1</div>
          <div className="timeline-seg e2" style={seg(1982.75, 1987)}>E2</div>
        </div>
        <div className="timeline-scale">
          <span>1977</span><span>1979</span><span>1981</span><span>1983</span><span>1985</span><span>1986</span>
        </div>
      </div>

      <div className="detail-section">
        <div className="section-head">
          <h2>Гамма двигателей</h2>
          <span className="count">{engines.length} вариантов</span>
          <div className="spacer" />
          <div className="view-toggle">
            {(['all', 'E1', 'E2'] as const).map((s) => (
              <button
                key={s}
                className={engineSeries === s ? 'active' : ''}
                onClick={() => setEngineSeries(s)}
              >
                {s === 'all' ? 'Все' : s}
              </button>
            ))}
          </div>
        </div>
        <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Код</th>
              <th>Обозначение</th>
              <th className="num">Объём</th>
              <th className="num">Мощность</th>
              <th>Топливо</th>
              <th>Серии</th>
              <th>Годы</th>
            </tr>
          </thead>
          <tbody>
            {engines.map((e) => (
              <tr key={e.code}>
                <td className="mono">{e.code}</td>
                <td>{e.label}</td>
                <td className="num">{e.cc} см³</td>
                <td className="num">{e.ps} л.с.</td>
                <td>{FUEL_LABELS[e.fuel] || e.fuel}</td>
                <td className="mono">{e.series.join(' / ')}</td>
                <td className="mono">{e.years}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>

        <div className="disclaimer">
          Значения мощности, объёма и годов приведены как справочные ориентиры для кузовов
          европейского рынка: комплектации и рынки отличались, а данные в брошюрах разных лет
          расходятся. Любую запись в реестре можно исправить вручную — справочник нужен для
          проверки, а не как истина в последней инстанции.
        </div>
      </div>

      <div className="detail-section">
        <div className="section-head">
          <h2>Кузова</h2>
        </div>
        <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr><th>Кузов</th><th>Код</th><th className="num">Двери</th><th>Серии</th><th className="num">В реестре</th></tr>
          </thead>
          <tbody>
            {reference.bodies.map((b) => {
              const count = facets.bodies.find((x) => x.body === b.key)?.count ?? 0;
              return (
                <tr key={b.key}>
                  <td>{b.label}</td>
                  <td className="mono">{b.key}</td>
                  <td className="num">{b.key === 'sedan2' ? 2 : b.key === 'caravan3' ? 3 : b.key === 'caravan5' ? 5 : 4}</td>
                  <td className="mono">
                    {reference.models.filter((m) => m.bodies.includes(b.key)).map((m) => m.code).join(' / ')}
                  </td>
                  <td className="num">{count || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>

      <div className="detail-section">
        <div className="section-head">
          <h2>Фотоархив модели</h2>
          <span className="count">
            {archive ? `${archive.stats.photos} снимков` : 'не собран'}
          </span>
          <div className="spacer" />
          <button className="btn btn--sm btn--ghost" onClick={refreshArchive} disabled={collecting}>
            {collecting ? 'Собираю…' : 'Обновить из Commons'}
          </button>
        </div>
        <p className="archive-lede">
          Снимки реальных машин Rekord E из Wikimedia Commons — только свободные лицензии
          (CC0, CC BY, CC BY-SA). У каждого кадра сохранён автор и ссылка на страницу файла;
          это иллюстрации модели, а не привязка к конкретной записи реестра.
        </p>
        {archive && archive.photos.length ? (
          <div className="archive-grid">
            {archive.photos.map((p) => (
              <figure className="archive-card" key={p.key}>
                <a href={p.page_url || '#'} target="_blank" rel="noreferrer">
                  <img src={p.file} alt={p.title} loading="lazy" />
                </a>
                <figcaption>
                  <span className="archive-caption">{p.title}</span>
                  <span className="archive-meta">
                    {p.series ? `${p.series} · ` : ''}{p.year ? `${p.year} · ` : ''}{p.author}
                  </span>
                  <span className="archive-meta">
                    {p.license_url
                      ? <a href={p.license_url} target="_blank" rel="noreferrer">{p.license}</a>
                      : p.license}
                    {' · '}
                    <a href={p.page_url || '#'} target="_blank" rel="noreferrer">Commons</a>
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <p className="muted">
            Архив пуст. Запустите <code>npm run collect</code> или кнопку выше — фотографии
            скачаются в <code>public/images/commons/</code> и появятся здесь.
          </p>
        )}
        {archiveNote ? <p className="form-hint" style={{ marginTop: 12 }}>{archiveNote}</p> : null}
      </div>

      {archive && archive.facts.length ? (
        <div className="detail-section">
          <div className="section-head">
            <h2>Справка из Wikipedia</h2>
            <span className="count">{archive.facts.length} языка</span>
          </div>
          <div className="fact-grid">
            {archive.facts.map((f) => (
              <article className="fact-card" key={`${f.lang}-${f.title}`}>
                <div className="eyebrow">{f.lang.toUpperCase()} · {f.title}</div>
                <p>{f.extract}</p>
                <a className="fact-link" href={f.url || '#'} target="_blank" rel="noreferrer">
                  Читать статью →
                </a>
              </article>
            ))}
          </div>
          <p className="form-hint" style={{ marginTop: 12 }}>
            Текст статей Wikipedia доступен по лицензии CC BY-SA; ссылка на источник обязательна.
          </p>
        </div>
      ) : null}
    </div>
  );
}
