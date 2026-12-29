import { useEffect, useState } from 'react';
import type { Car } from '../types';
import { api } from '../lib/api';
import { go } from '../lib/router';
import { BODY_LABELS, SOURCE_LABELS } from '../lib/format';
import { SeriesChip } from './ui';

export default function MergePage({ toast, reload }: { toast: (msg: string, tone?: 'ok' | 'error') => void; reload: () => void }) {
  const [groups, setGroups] = useState<{ reason: string; key: string; score?: number; cars: Car[] }[]>([]);
  const [merged, setMerged] = useState<Awaited<ReturnType<typeof api.mergedDuplicates>>['merged']>([]);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    try {
      const [res, mergedRes] = await Promise.all([api.duplicates(), api.mergedDuplicates()]);
      setGroups(res.groups || []);
      setMerged(mergedRes.merged || []);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { load(); }, []);

  const merge = async (keep: string, drop: string) => {
    if (!window.confirm('Объединить записи? Вторая запись будет удалена, её фото и данные перенесены.')) return;
    setBusy(true);
    try {
      await api.mergeCars(keep, drop);
      toast('Записи объединены');
      await load();
      reload();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async (a: string, b: string) => {
    setBusy(true);
    try {
      await api.dismissDuplicate(a, b);
      toast('Отмечено как разные машины');
      await load();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Слияние дубликатов</div>
        <h1>Подозрительные совпадения</h1>
        <p>
          Машины, которые могут быть одним экземпляром. Поиск учитывает одинаковый госномер,
          VIN/номер кузова, ту же страницу объявления, одинаковые или похожие фотографии,
          похожие номера и VIN, совпадение владельца, а также год, кузов, мотор, цвет и город.
          У каждой группы показан балл сходства (0–100), группы отсортированы по нему.
          Проверьте фотографии и данные, затем объедините записи или отметьте их как разные машины.
        </p>
        <p>
          Правило объединения: приоритетная карточка — с Drive2 (drive2). При слиянии основной
          остаётся она: её поля и фото сохраняются, а вторая запись переносится в неё.
        </p>
        <p>
          Правило объединения номера (ГРЗ): номер с PlatesMania (platesmania) приоритетнее
          любого другого, кроме вручную введённого (manual/human). При слиянии он перезаписывает
          номер из менее приоритетного источника.
        </p>
      </div>

      {busy && groups.length === 0 ? <p className="muted">Загрузка…</p> : null}

      {!busy && groups.length === 0 ? (
        <div className="empty-state">
          <h3>Подозрительных совпадений нет</h3>
          <p>Все записи выглядят уникальными по госномеру, VIN и отпечатку.</p>
        </div>
      ) : null}

      {groups.map((g, gi) => (
        <section className="panel" key={gi} style={{ marginBottom: 24 }}>
          <div className="panel-head">
            <h2>{g.reason}</h2>
            <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
              {g.score != null ? `балл ${g.score} · ` : ''}{g.key}
            </span>
          </div>
          <div className="panel-body">
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${g.cars.length}, 1fr)`, gap: 16 }}>
              {g.cars.map((c) => (
                <div key={c.id} className="merge-card">
                  <div className="merge-card-head">
                    <SeriesChip series={c.series} />
                    <a href={`#/car/${c.id}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
                      {c.registry_no}
                    </a>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 8 }}>
                    {c.year} · {BODY_LABELS[c.body] || c.body} · {c.engine_label || '—'} · {c.color_name || '—'}
                  </div>
                  <div className="mono" style={{ fontSize: 11, marginBottom: 8 }}>
                    {c.city || '—'}, {c.country || '—'} · VIN: {c.vin || '—'} · ГРЗ: {c.plate || '—'}
                  </div>
                  <div className="merge-photos">
                    {(c.photos || []).slice(0, 6).map((p) => (
                      <img key={p.id} src={p.url} alt={p.caption || ''} style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: 6, marginBottom: 6 }} loading="lazy" />
                    ))}
                    {(!c.photos || c.photos.length === 0) ? (
                      <div className="muted" style={{ fontSize: 11 }}>Фото нет</div>
                    ) : null}
                  </div>
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 6 }}>
                    Источник: {SOURCE_LABELS[c.source] || c.source}
                  </div>
                  {c.notes ? <p style={{ fontSize: 11.5, marginTop: 6 }}>{c.notes}</p> : null}
                </div>
              ))}
            </div>
            <div className="button-row" style={{ marginTop: 14, flexWrap: 'wrap' }}>
              {g.cars.map((c, i) =>
                g.cars.slice(i + 1).map((other) => (
                  <span key={c.id + other.id} style={{ display: 'inline-flex', gap: 6, marginRight: 8 }}>
                    <button className="btn btn--sm btn--primary" onClick={() => merge(c.id, other.id)} disabled={busy}>
                      Объединить {c.registry_no} ← {other.registry_no}
                    </button>
                    <button className="btn btn--sm btn--ghost" onClick={() => dismiss(c.id, other.id)} disabled={busy}>
                      Разные
                    </button>
                  </span>
                )),
              )}
            </div>
          </div>
        </section>
      ))}

      <section className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <h2>Ранее объединённые дубликаты</h2>
          <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>{merged.length}</span>
        </div>
        <div className="panel-body">
          <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
            Эти записи уже слиты в одну. Номер в реестре удалён, данные и фото перенесены
            в оставшуюся карточку.
          </p>
          {merged.length === 0 ? <p className="muted">Слияний пока не было.</p> : null}
          {merged.length > 0 ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Удалённый номер</th>
                    <th>Перенесён в</th>
                    <th>Машина</th>
                    <th>Город</th>
                    <th>Дата</th>
                  </tr>
                </thead>
                <tbody>
                  {merged.map((m) => (
                    <tr key={m.id}>
                      <td className="mono">{m.mergedRegistryNo}</td>
                      <td className="mono">
                        {m.keepId ? (
                          <a href={`#/car/${m.keepId}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
                            {m.keepRegistryNo}
                          </a>
                        ) : (
                          <span title="Карточка удалена позже">{m.keepRegistryNo} (нет в реестре)</span>
                        )}
                      </td>
                      <td>
                        {m.year || '—'} · {BODY_LABELS[m.body || ''] || m.body || '—'} · {m.plate || '—'}
                      </td>
                      <td>{m.city || '—'}</td>
                      <td className="mono">{String(m.ts || '').slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </section>

      <div className="button-row" style={{ marginTop: 16 }}>
        <button className="btn btn--ghost" onClick={load} disabled={busy}>Обновить список</button>
        <a className="btn btn--ghost" href="#/">В реестр</a>
      </div>
    </div>
  );
}
