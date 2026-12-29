import { useEffect, useRef, useState } from 'react';
import type { Car } from '../types';
import { api } from '../lib/api';
import { BODY_LABELS } from '../lib/format';

const BODIES = ['sedan2', 'sedan4', 'caravan3', 'caravan5'];
const BODY_FILTERS: { key: string; label: string }[] = [
  { key: 'all', label: 'Все кузова' },
  { key: 'sedan2', label: 'Седан 2-дв.' },
  { key: 'sedan4', label: 'Седан 4-дв.' },
  { key: 'caravan3', label: 'Caravan 3-дв.' },
  { key: 'caravan5', label: 'Caravan 5-дв.' },
];
const DOORS: Record<string, number> = { sedan2: 2, sedan4: 4, caravan3: 3, caravan5: 5 };

type WeakInfo = { body: string; pred: string | null; conf: number | null; reason: string };

export default function BodyReviewPage({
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
  const [bodyFilter, setBodyFilter] = useState('all');
  const [weakMap, setWeakMap] = useState<Map<string, WeakInfo>>(new Map());
  const [weakLoaded, setWeakLoaded] = useState(false);
  const [weakAt, setWeakAt] = useState<string | null>(null);
  const [modelInfo, setModelInfo] = useState<{ holdout?: { all?: number; human?: number; auto?: number }; trainedAt?: string; features?: string } | null>(null);
  const [statsInfo, setStatsInfo] = useState<any>(null);
  const [retrainStatus, setRetrainStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [recognizeStatus, setRecognizeStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const wasRunningRef = useRef(false);
  const running = !!retrainStatus?.running || !!recognizeStatus?.running;

  useEffect(() => {
    let timer: any = null;
    const poll = async () => {
      try {
        const s = await api.bodyRetrainStatus();
        setRetrainStatus({ running: s.running, startedAt: s.startedAt, pid: s.pid ?? null, log: s.log });
      } catch { /* ignore */ }
      try {
        const s = await api.bodyRecognizeStatus();
        setRecognizeStatus({ running: s.running, startedAt: s.startedAt, pid: s.pid ?? null, log: s.log });
      } catch { /* ignore */ }
    };
    poll();
    timer = setInterval(poll, 2000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (wasRunningRef.current && !running) {
      (async () => {
        try {
          const r = await api.bodyWeak();
          const m = new Map<string, WeakInfo>();
          for (const w of r.weak || []) m.set(w.registryNo, { body: w.body, pred: w.pred ?? null, conf: w.conf ?? null, reason: w.reason });
          setWeakMap(m);
          setWeakAt(r.generatedAt);
          setModelInfo(r.model ?? null);
          setStatsInfo(r.stats ?? null);
        } catch { /* ignore */ }
      })();
    }
    wasRunningRef.current = running;
  }, [running]);

  useEffect(() => {
    (async () => {
      try {
        const r = await api.bodyWeak();
        const m = new Map<string, WeakInfo>();
        for (const w of r.weak || []) {
          m.set(w.registryNo, { body: w.body, pred: w.pred ?? null, conf: w.conf ?? null, reason: w.reason });
        }
        setWeakMap(m);
        setWeakAt(r.generatedAt);
        setModelInfo(r.model ?? null);
        setStatsInfo(r.stats ?? null);
      } catch { /* ignore */ }
      finally { setWeakLoaded(true); }
    })();
  }, []);

  const candidates = cars.filter((c) => {
    if (hidden.has(c.id)) return false;
    if (!c.body) return false;
    if (c.body_source === 'manual' || c.body_source === 'human') return false;
    if (mode === 'weak' && !weakMap.has(c.registry_no)) return false;
    return true;
  });

  // Фильтр по текущему кузову машины. Предсказание модели видно на карточке.
  const inBody = (c: Car, key: string) => key === 'all' || c.body === key;

  const bodyCount = (key: string) =>
    key === 'all' ? candidates.length : candidates.filter((c) => inBody(c, key)).length;

  const items = candidates.filter((c) => inBody(c, bodyFilter));

  const save = async (car: Car, body: string) => {
    setBusy(true);
    try {
      await api.updateCar(car.id, { body, body_source: 'human', doors: DOORS[body] ?? null });
      toast?.(`Сохранено: ${BODY_LABELS[body] || body}`);
      setHidden((prev) => new Set(prev).add(car.id));
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const weakCount = candidates.filter((c) => weakMap.has(c.registry_no)).length;

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Распознавание кузова</div>
        <h1>Проверка типа кузова</h1>
        <p>
          Машины, кузов которых указан автоматически или распознан моделью неуверенно.
          Подтвердите кузов, если он верный, или выберите правильный. Подтверждённые и
          исправленные кузова не перезаписываются импортом и попадают в обучение модели.
        </p>
        {modelInfo?.holdout ? (
          <p className="muted" style={{ fontSize: 12 }}>
            Модель: CLIP + ResNet (фото с разных сторон, согласие снимков, правило поколения E2
            и проверка текста объявления). Точность на отложенной выборке:{' '}
            {Math.round((modelInfo.holdout.all || 0) * 100)}% в целом,{' '}
            {Math.round((modelInfo.holdout.auto || 0) * 100)}% по авто-меткам,{' '}
            {Math.round((modelInfo.holdout.human || 0) * 100)}% по ручным меткам (сложные случаи).
          </p>
        ) : null}
      </div>

      <div className="statstrip" style={{ marginBottom: 24 }}>
        <div className="stat">
          <div className="stat-value">{items.length}</div>
          <div className="stat-label">на проверке{mode === 'weak' ? ' (неуверенные)' : ''}</div>
        </div>
        {mode === 'all' ? (
          <div className="stat">
            <div className="stat-value">{weakCount}</div>
            <div className="stat-label">неуверенных среди них</div>
          </div>
        ) : null}
        {weakAt ? (
          <div className="stat">
            <div className="stat-value" style={{ fontSize: 13 }}>{weakAt.slice(0, 10)}</div>
            <div className="stat-label">отчёт модели</div>
          </div>
        ) : null}
      </div>

      <div className="button-row" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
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
      </div>

      <div className="button-row" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <button className="btn btn--sm btn--ghost" onClick={async () => { setBusy(true); try { await api.retrainBody(); toast?.('Переобучение кузова запущено'); } catch (e:any){ toast?.(e.message||'Ошибка','error'); } finally { setBusy(false); } }} disabled={busy || running}>
          Переобучить модель
        </button>
        <button className="btn btn--sm btn--ghost" onClick={async () => { setBusy(true); try { await api.bodyRecognize(); toast?.('Распознавание кузова запущено'); } catch (e:any){ toast?.(e.message||'Ошибка','error'); } finally { setBusy(false); } }} disabled={busy || running}>
          {recognizeStatus?.running ? 'Распознавание идёт…' : 'Перезапустить распознавание'}
        </button>
        {BODY_FILTERS.map((f) => (
          <button
            key={f.key}
            className={`btn btn--sm ${bodyFilter === f.key ? 'btn--primary' : 'btn--ghost'}`}
            onClick={() => setBodyFilter(f.key)}
            disabled={busy}
          >
            {f.label} ({bodyCount(f.key)})
          </button>
        ))}
      </div>

      {mode === 'weak' && weakMap.size === 0 && weakLoaded ? (
        <div className="empty-state">
          <h3>Нет данных о неуверенных</h3>
          <p>Нет кузовов, которые модель считает спорными.</p>
        </div>
      ) : null}

      {(weakAt || modelInfo) ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Итоги последнего распознавания</h3></div>
          <div className="panel-body" style={{ fontSize: 13 }}>
            <p style={{ margin: '0 0 6px' }}>
              Отчёт от {weakAt ? weakAt.slice(0, 10) : '—'}
              {modelInfo?.trainedAt ? ` · модель обучена ${String(modelInfo.trainedAt).slice(0, 10)}` : ''}
            </p>
            <p style={{ margin: 0, opacity: 0.8 }}>
              {modelInfo?.holdout?.all != null ? `Точность (holdout): ${Math.round(modelInfo.holdout.all * 100)}%` : ''}
              {statsInfo?.applied != null ? ` · применено: ${statsInfo.applied}` : ''}
              {statsInfo?.written != null ? ` · записано: ${statsInfo.written}` : ''}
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
          <div className="panel-head"><h3>Идёт распознавание кузова…</h3></div>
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
        const guess = w?.pred && w.pred !== car.body ? w.pred : null;
        return (
          <section className="panel" key={car.id} style={{ marginBottom: 20 }}>
            <div className="panel-head">
              <h2>
                <a href={`#/car/${car.id}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
                  {car.registry_no}{car.plate ? ` · ${car.plate}` : ''}
                </a>
              </h2>
              <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
                {car.year} · {car.plate || '—'} · {car.body_source || 'import'}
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
                Текущий кузов: <b>{BODY_LABELS[car.body] || car.body}</b>
                {w ? (
                  <span style={{ marginLeft: 12, fontSize: 12, opacity: 0.7 }}>
                    причина: <b>{w.reason}</b>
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
                    Принять: {BODY_LABELS[guess] || guess}
                  </button>
                ) : null}
                <button
                  className={guess ? 'btn btn--sm btn--ghost' : 'btn btn--sm btn--primary'}
                  disabled={busy}
                  onClick={() => save(car, car.body)}
                >
                  Подтвердить {BODY_LABELS[car.body] || car.body}
                </button>
                {BODIES.filter((b) => b !== car.body && b !== guess).map((b) => (
                  <button
                    key={b}
                    className="btn btn--sm btn--ghost"
                    disabled={busy}
                    onClick={() => save(car, b)}
                  >
                    {BODY_LABELS[b] || b}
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
