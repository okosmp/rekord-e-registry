import type { Bootstrap } from '../types';

function BarChart({ title, items, labelKey, valueKey, maxItems = 12 }: {
  title: string;
  items: any[];
  labelKey: string;
  valueKey: string;
  maxItems?: number;
}) {
  const shown = items.slice(0, maxItems);
  const max = Math.max(...shown.map((x) => x[valueKey] || 0), 1);
  return (
    <div className="panel" style={{ marginBottom: 16 }}>
      <div className="panel-head"><h2>{title}</h2></div>
      <div className="panel-body">
        {shown.map((x, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <div className="mono" style={{ width: 160, fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {x[labelKey] ?? '—'}
            </div>
            <div style={{ flex: 1, height: 14, background: 'rgba(0,0,0,0.06)', borderRadius: 2, overflow: 'hidden' }}>
              <div style={{ width: `${((x[valueKey] || 0) / max) * 100}%`, height: '100%', background: 'var(--accent, #8b6f3a)' }} />
            </div>
            <div className="mono" style={{ width: 40, fontSize: 11, textAlign: 'right' }}>{x[valueKey]}</div>
          </div>
        ))}
        {items.length > maxItems ? (
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>…и ещё {items.length - maxItems}</div>
        ) : null}
      </div>
    </div>
  );
}

export default function StatsPage({ stats }: { stats: Bootstrap['stats'] }) {
  const s: any = stats;
  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Аналитика</div>
        <h1>Статистика реестра</h1>
        <p>Сводные счётчики по {s.total} записям.</p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 24 }}>
        {[
          { label: 'Всего записей', value: s.total },
          { label: 'Фото всего', value: s.photos },
          { label: 'С номером', value: s.total - (s.noPlate || 0) },
          { label: 'Без номера', value: s.noPlate || 0 },
          { label: 'Без фото', value: s.noPhoto || 0 },
          { label: 'Без VIN', value: s.noVin || 0 },
          { label: 'Россия и СНГ', value: s.cis },
          { label: 'Годы', value: `${s.yearMin}–${s.yearMax}` },
        ].map((x) => (
          <div key={x.label} className="panel" style={{ padding: 12 }}>
            <div className="mono" style={{ fontSize: 10, opacity: 0.6, textTransform: 'uppercase', letterSpacing: '0.08em' }}>{x.label}</div>
            <div style={{ fontSize: 22, fontWeight: 600, marginTop: 4 }}>{x.value}</div>
          </div>
        ))}
      </div>

      <BarChart title="По годам выпуска" items={s.byYear || []} labelKey="year" valueKey="count" maxItems={20} />
      <BarChart title="По кузовам" items={(s.byBody || []).map((x: any) => ({ name: x.body, count: x.count }))} labelKey="name" valueKey="count" />
      <BarChart title="По простым цветам" items={(s.byColorSimple || []).map((x: any) => ({ name: x.color, count: x.count }))} labelKey="name" valueKey="count" />
      <BarChart title="По заводским цветам" items={(s.byColorName || []).map((x: any) => ({ name: x.color, count: x.count }))} labelKey="name" valueKey="count" />
      <BarChart title="По двигателям" items={(s.byEngine || []).map((x: any) => ({ name: x.engine, count: x.count }))} labelKey="name" valueKey="count" />
      <BarChart title="По странам" items={(s.byCountry || []).map((x: any) => ({ name: x.country, count: x.count }))} labelKey="name" valueKey="count" />
      <BarChart title="По источникам" items={(s.bySource || []).map((x: any) => ({ name: x.source, count: x.count }))} labelKey="name" valueKey="count" />
    </div>
  );
}
