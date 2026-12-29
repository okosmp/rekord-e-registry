import { useEffect, useRef, useState } from 'react';
import type { Car } from '../types';
import { api } from '../lib/api';

type WeakInfo = { series: string; pred: string | null; conf: number | null; reason: string };

export default function SeriesReviewPage({
  cars,
  toast,
  reload,
}: {
  cars: Car[];
  toast?: (msg: string, tone?: 'ok' | 'error') => void;
  reload?: () => void;
}) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'all' | 'weak'>('weak');
  const [weakMap, setWeakMap] = useState<Map<string, WeakInfo>>(new Map());
  const [weakLoaded, setWeakLoaded] = useState(false);
  const [weakAt, setWeakAt] = useState<string | null>(null);
  const [summary, setSummary] = useState<any>(null);
  const wasRunningRef = useRef(false);
  const [retrainStatus, setRetrainStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [recognizeStatus, setRecognizeStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const running = !!retrainStatus?.running || !!recognizeStatus?.running;

  useEffect(() => {
    let timer: any = null;
    const poll = async () => {
      try {
        const s = await api.seriesRetrainStatus();
        setRetrainStatus({ running: s.running, startedAt: s.startedAt, pid: s.pid ?? null, log: s.log });
      } catch { /* ignore */ }
      try {
        const s = await api.seriesRecognizeStatus();
        setRecognizeStatus({ running: s.running, startedAt: s.startedAt, pid: s.pid ?? null, log: s.log });
      } catch { /* ignore */ }
    };
    poll();
    timer = setInterval(poll, 2000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await api.seriesWeak();
        const m = new Map<string, WeakInfo>();
        for (const w of r.weak || []) {
          m.set(w.registryNo, { series: w.series, pred: w.pred ?? null, conf: w.conf ?? null, reason: w.reason });
        }
        setWeakMap(m);
        setWeakAt(r.generatedAt);
        setSummary(r.summary ?? null);
      } catch { /* ignore */ }
      finally { setWeakLoaded(true); }
    })();
  }, []);

  useEffect(() => {
    if (wasRunningRef.current && !running) {
      (async () => {
        try {
          const r = await api.seriesWeak();
          const m = new Map<string, WeakInfo>();
          for (const w of r.weak || []) m.set(w.registryNo, { series: w.series, pred: w.pred ?? null, conf: w.conf ?? null, reason: w.reason });
          setWeakMap(m);
          setWeakAt(r.generatedAt);
          setSummary(r.summary ?? null);
        } catch { /* ignore */ }
      })();
    }
    wasRunningRef.current = running;
  }, [running]);

  const candidates = cars.filter((c) => {
    if (hidden.has(c.id)) return false;
    if (c.series_source === 'manual' || c.series_source === 'human') return false;
    if (mode === 'weak' && !weakMap.has(c.registry_no)) return false;
    return true;
  });

  const items = candidates;

  const save = async (car: Car, series: string) => {
    setBusy(true);
    try {
      await api.updateCar(car.id, { series, series_source: 'human' });
      toast?.(`Сохранено: ${series}`);
      setHidden((prev) => new Set(prev).add(car.id));
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const retrain = async () => {
    setBusy(true);
    try {
      await api.retrainSeries();
      toast?.('Переобучение модели запущено');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Распознавание серии</div>
        <h1>Проверка E1 / E2</h1>
        <p>
          Машины, серия которых распознана автоматически или вызывает сомнения.
          Подтвердите серию, если она верная, или выберите правильную. Подтверждённые
          и исправленные серии не перезаписываются импортом и попадают в обучение модели.
        </p>
      </div>

      <div className="statstrip" style={{ marginBottom: 24 }}>
        <div className="stat">
          <div className="stat-value">{items.length}</div>
          <div className="stat-label">на проверке{mode === 'weak' ? ' (неуверенные)' : ''}</div>
        </div>
        {weakAt ? (
          <div className="stat">
            <div className="stat-value" style={{ fontSize: 13 }}>{weakAt.slice(0, 10)}</div>
            <div className="stat-label">отчёт модели</div>
          </div>
        ) : null}
      </div>

      <div className="button-row" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <button
          className={`btn btn--sm ${mode === 'weak' ? 'btn--primary' : 'btn--ghost'}`}
          onClick={() => setMode('weak')}
          disabled={busy || !weakLoaded}
        >
          Только неуверенные{weakLoaded ? ` (${weakMap.size})` : ''}
        </button>
        <button
          className={`btn btn--sm ${mode === 'all' ? 'btn--primary' : 'btn--ghost'}`}
          onClick={() => setMode('all')}
          disabled={busy}
        >
          Все автоматические
        </button>
        <button className="btn btn--sm btn--ghost" onClick={retrain} disabled={busy || running}>
          Переобучить модель
        </button>
        <button className="btn btn--sm btn--ghost" onClick={async () => { setBusy(true); try { await api.seriesRecognize(); toast?.('Распознавание серий запущено'); } catch (e:any){ toast?.(e.message||'Ошибка','error'); } finally { setBusy(false); } }} disabled={busy || running}>
          {recognizeStatus?.running ? 'Распознавание идёт…' : 'Перезапустить распознавание'}
        </button>
      </div>

      {mode === 'weak' && weakMap.size === 0 && weakLoaded ? (
        <div className="empty-state">
          <h3>Нет данных о неуверенных</h3>
          <p>Нет серий, которые модель считает спорными.</p>
        </div>
      ) : null}

      {summary ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Итоги последнего распознавания</h3></div>
          <div className="panel-body" style={{ fontSize: 13 }}>
            <p style={{ margin: '0 0 6px' }}>
              Отчёт от {summary.generatedAt ? summary.generatedAt.slice(0, 10) : '—'}
              {summary.model ? ` · модель: ${summary.model}` : ''}
            </p>
            <p style={{ margin: 0, opacity: 0.8 }}>
              Всего машин в отчёте: {summary.total ?? '—'} · слабых (на проверке): {summary.weak ?? '—'}
              {summary.noPhoto != null ? ` · без фото: ${summary.noPhoto}` : ''}
              {summary.updated != null ? ` · обновлено: ${summary.updated}` : ''}
            </p>
          </div>
        </div>
      ) : null}

      {retrainStatus?.running ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Идёт переобучение модели…</h3></div>
          <div className="panel-body">
            <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>
              {retrainStatus.log || 'Запуск…'}
            </pre>
          </div>
        </div>
      ) : null}

      {recognizeStatus?.running ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Идёт распознавание серий…</h3></div>
          <div className="panel-body">
            <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>
              {recognizeStatus.log || 'Запуск…'}
            </pre>
          </div>
        </div>
      ) : null}

      {items.length === 0 && !(mode === 'weak' && weakMap.size === 0) ? (
        <div className="empty-state">
          <h3>Всё проверено</h3>
          <p>Нет машин в этом фильтре, ожидающих проверки.</p>
        </div>
      ) : null}

      {items.map((car) => {
        const w = weakMap.get(car.registry_no);
        const guess = w?.pred && w.pred !== car.series ? w.pred : null;
        return (
          <section className="panel" key={car.id} style={{ marginBottom: 20 }}>
            <div className="panel-head">
              <h2>
                <a href={`#/car/${car.id}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
                  {car.registry_no}{car.plate ? ` · ${car.plate}` : ''}
                </a>
              </h2>
              <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
                {car.year} · {car.plate || '—'} · {car.series_source || 'import'}
              </span>
            </div>
            <div className="panel-body">
              {car.photos?.length ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  {car.photos.slice(0, 3).map((p) => (
                    <a key={p.id} href={p.url} target="_blank" rel="noreferrer">
                      <img
                        src={p.url}
                        alt={car.registry_no}
                        style={{ width: 160, height: 110, objectFit: 'cover', borderRadius: 6, background: '#111' }}
                        loading="lazy"
                      />
                    </a>
                  ))}
                </div>
              ) : (
                <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>Фотографий нет.</p>
              )}

              <div style={{ marginBottom: 12 }}>
                Текущая серия: <b>{car.series}</b>
                {w ? (
                  <span style={{ marginLeft: 12, fontSize: 12, opacity: 0.7 }}>
                    {w.reason}
                    {w.pred ? ` · модель: ${w.pred}` : ''}
                  </span>
                ) : null}
              </div>

              <div className="button-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {guess ? (
                  <button
                    className="btn btn--sm btn--primary"
                    disabled={busy}
                    onClick={() => save(car, guess)}
                  >
                    Принять: {guess}
                  </button>
                ) : null}
                <button
                  className={guess ? 'btn btn--sm btn--ghost' : 'btn btn--sm btn--primary'}
                  disabled={busy}
                  onClick={() => save(car, car.series)}
                >
                  Подтвердить {car.series}
                </button>
                {['E1', 'E2'].filter((s) => s !== car.series && s !== guess).map((s) => (
                  <button
                    key={s}
                    className="btn btn--sm btn--ghost"
                    disabled={busy}
                    onClick={() => save(car, s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </section>
        );
      })}

      <div className="button-row" style={{ marginTop: 16 }}>
        <a className="btn btn--ghost" href="#/">В реестр</a>
      </div>
    </div>
  );
}