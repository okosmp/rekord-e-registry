import { useEffect, useRef, useState } from 'react';
import type { Car } from '../types';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';
import { Swatch } from './ui';
import { simpleColorHex } from '../lib/format';

const COLORS = [
  'красный', 'оранжевый', 'жёлтый', 'зелёный', 'голубой', 'синий',
  'фиолетовый', 'розовый', 'коричневый', 'белый', 'серый', 'чёрный',
  'бежевый', 'золотистый', 'серебристый', 'бирюзовый',
];

type WeakInfo = { before: string; pred: string; conf: number };

export default function ColorReviewPage({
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
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [retrainStatus, setRetrainStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [recognizeStatus, setRecognizeStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [mode, setMode] = useState<'all' | 'weak' | 'none'>('all');
  const [weakMap, setWeakMap] = useState<Map<string, WeakInfo>>(new Map());
  const [weakLoaded, setWeakLoaded] = useState(false);
  const [weakAt, setWeakAt] = useState<string | null>(null);
  const [summary, setSummary] = useState<any>(null);
  const wasRunningRef = useRef(false);
  const running = !!retrainStatus?.running || !!recognizeStatus?.running;

  useEffect(() => {
    let timer: any = null;
    const poll = async () => {
      try {
        const s = await api.colorRetrainStatus();
        setRetrainStatus({ running: s.running, startedAt: s.startedAt, pid: s.pid ?? null, log: s.log });
      } catch { /* ignore */ }
      try {
        const s = await api.colorRecognizeStatus();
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
        const r = await api.colorWeak();
        const m = new Map<string, WeakInfo>();
        for (const w of r.weak || []) {
          m.set(w.registryNo, { before: w.before, pred: w.pred, conf: w.conf });
        }
        setWeakMap(m);
        setWeakAt(r.generatedAt ?? null);
        setSummary(r.summary ?? null);
      } catch { /* ignore */ }
      finally { setWeakLoaded(true); }
    })();
  }, []);

  useEffect(() => {
    if (wasRunningRef.current && !running) {
      (async () => {
        try {
          const r = await api.colorWeak();
          const m = new Map<string, WeakInfo>();
          for (const w of r.weak || []) m.set(w.registryNo, { before: w.before, pred: w.pred, conf: w.conf });
          setWeakMap(m);
          setWeakAt(r.generatedAt ?? null);
          setSummary(r.summary ?? null);
        } catch { /* ignore */ }
      })();
    }
    wasRunningRef.current = running;
  }, [running]);

  const isUnknown = (c: Car) => !c.color_simple || c.color_simple === 'неизвестно';
  const isAuto = (c: Car) => c.color_source !== 'manual' && c.color_source !== 'human';

  const items = cars.filter((c) => {
    if (hidden.has(c.id)) return false;
    if (!isAuto(c)) return false;
    if (mode === 'weak') {
      if (!weakMap.has(c.registry_no)) return false;
      return !isUnknown(c);
    }
    if (mode === 'none') {
      return isUnknown(c);
    }
    // all: all automatic colors, including unrecognized
    return true;
  });

  const save = async (car: Car, color: string) => {
    setBusy(true);
    try {
      await api.updateCar(car.id, { color_simple: color, color_source: 'human' });
      toast?.(`Сохранено: ${color}`);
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
      await api.retrainColor();
      toast?.('Переобучение модели запущено');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const weakCount = items.filter((c) => weakMap.has(c.registry_no)).length;
  const noneCount = cars.filter((c) => !hidden.has(c.id) && c.color_source !== 'manual' && c.color_source !== 'human' && (!c.color_simple || c.color_simple === 'неизвестно')).length;

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Распознавание цвета</div>
        <h1>Проверка цвета кузова</h1>
        <p>
          Машины, цвет которых распознан автоматически. Подтвердите цвет, если он верный,
          или выберите правильный. Подтверждённые и исправленные цвета попадают в обучение
          модели.
        </p>
      </div>

      <div className="statstrip" style={{ marginBottom: 24 }}>
        <div className="stat">
          <div className="stat-value">{items.length}</div>
          <div className="stat-label">
            {mode === 'weak' ? 'на проверке (неуверенные)' : mode === 'none' ? 'без распознанного цвета' : 'на проверке'}
          </div>
        </div>
        {mode === 'all' ? (
          <div className="stat">
            <div className="stat-value">{weakCount}</div>
            <div className="stat-label">неуверенных среди них</div>
          </div>
        ) : null}
      </div>

      <div className="button-row" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <button
          className={`btn btn--sm ${mode === 'all' ? 'btn--primary' : 'btn--ghost'}`}
          onClick={() => setMode('all')}
          disabled={busy}
        >
          Все автоматические
        </button>
        <button
          className={`btn btn--sm ${mode === 'weak' ? 'btn--primary' : 'btn--ghost'}`}
          onClick={() => setMode('weak')}
          disabled={busy || !weakLoaded}
        >
          Только неуверенные{weakLoaded ? ` (${weakMap.size})` : ''}
        </button>
        <button
          className={`btn btn--sm ${mode === 'none' ? 'btn--primary' : 'btn--ghost'}`}
          onClick={() => setMode('none')}
          disabled={busy}
        >
          Не распознано ({noneCount})
        </button>
        <button className="btn btn--sm btn--ghost" onClick={retrain} disabled={busy || running}>
          Переобучить модель
        </button>
        <button className="btn btn--sm btn--ghost" onClick={async () => { setBusy(true); try { await api.colorRecognize(); toast?.('Распознавание цвета запущено'); } catch (e:any){ toast?.(e.message||'Ошибка','error'); } finally { setBusy(false); } }} disabled={busy || running}>
          {recognizeStatus?.running ? 'Распознавание идёт…' : 'Перезапустить распознавание'}
        </button>
      </div>

      {mode === 'weak' && weakMap.size === 0 && weakLoaded ? (
        <div className="empty-state">
          <h3>Нет данных о неуверенных</h3>
          <p>Запустите recolor, чтобы получить список слабых расхождений.</p>
        </div>
      ) : null}

      {summary ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Итоги последнего распознавания</h3></div>
          <div className="panel-body" style={{ fontSize: 13 }}>
            <p style={{ margin: '0 0 6px' }}>
              Отчёт от {summary.generatedAt ? String(summary.generatedAt).slice(0, 10) : '—'}
              {summary.model ? ` · модель: ${summary.model}` : ''}
            </p>
            <p style={{ margin: 0, opacity: 0.8 }}>
              Всего: {summary.total ?? '—'} · слабых: {summary.weak ?? '—'}
              {summary.changed != null ? ` · изменено: ${summary.changed}` : ''}
              {summary.same != null ? ` · совпало: ${summary.same}` : ''}
              {summary.noPhoto != null ? ` · без фото: ${summary.noPhoto}` : ''}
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
          <div className="panel-head"><h3>Идёт распознавание цвета…</h3></div>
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
          <p>{mode === 'none'
            ? 'Нет машин, для которых цвет не распознан.'
            : 'Нет машин с автоматически распознанным цветом, ожидающих проверки.'}</p>
        </div>
      ) : null}

      {items.map((car) => {
        const w = weakMap.get(car.registry_no);
        return (
          <section className="panel" key={car.id} style={{ marginBottom: 20 }}>
            <div className="panel-head">
              <h2>
                <a href={`#/car/${car.id}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
                  {car.registry_no}{car.plate ? ` · ${car.plate}` : ''}
                </a>
              </h2>
              <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
                {car.year} · {car.plate || '—'} · {car.body} · {car.color_source}
              </span>
            </div>
            <div className="panel-body">
              {car.photos?.length ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  {car.photos.slice(0, 3).map((p) => (
                    <img
                      key={p.id}
                      src={p.url}
                      alt={car.registry_no}
                      style={{ width: 160, height: 110, objectFit: 'cover', borderRadius: 6, background: '#111', cursor: 'zoom-in' }}
                      loading="lazy"
                      onClick={() => setLightbox(p.url)}
                    />
                  ))}
                </div>
              ) : (
                <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>Фотографий нет.</p>
              )}

              <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {car.color_simple && car.color_simple !== 'неизвестно' ? (
                  <>Текущий цвет: <Swatch hex={simpleColorHex(car.color_simple)} name={car.color_simple} /> <b>{car.color_simple}</b></>
                ) : (
                  <>Текущий цвет: <b>не распознан</b></>
                )}
                {w ? (
                  <span style={{ marginLeft: 12, fontSize: 12, opacity: 0.7, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    модель: <Swatch hex={simpleColorHex(w.pred)} name={w.pred} /> <b>{w.pred}</b> (conf {w.conf})
                  </span>
                ) : null}
              </div>

              <div className="button-row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                {car.color_simple && car.color_simple !== 'неизвестно' ? (
                  <button
                    className="btn btn--sm btn--primary"
                    disabled={busy}
                    onClick={() => save(car, car.color_simple!)}
                  >
                    Подтвердить
                  </button>
                ) : null}
                {w?.pred ? (
                  <button
                    className="btn btn--sm btn--ghost"
                    disabled={busy || w.pred === car.color_simple}
                    onClick={() => save(car, w.pred)}
                    title="Установить цвет, предложенный моделью"
                  >
                    Принять цвет, распознанный моделью
                  </button>
                ) : null}
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {COLORS.map((col) => (
                  <button
                    key={col}
                    className="btn btn--sm btn--ghost"
                    disabled={busy}
                    onClick={() => save(car, col)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  >
                    <Swatch hex={simpleColorHex(col)} name={col} />
                    {col}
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

      {lightbox ? (
        <div
          onClick={() => setLightbox(null)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 1000,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out', padding: 24,
          }}
        >
          <img src={photoSrc(lightbox)} alt="" style={{ maxWidth: '90vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: 8 }} />
        </div>
      ) : null}
    </div>
  );
}