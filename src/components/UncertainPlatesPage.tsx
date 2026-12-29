import { useEffect, useState } from 'react';
import type { Car, PlateReportEntry, PlateUncertainResponse } from '../types';
import { api } from '../lib/api';
import { go } from '../lib/router';

type WeakInfo = { plate: string | null; crops?: number; votes?: number; candidates?: string[]; status: string; country?: string | null; template?: string | null; countryConfidence?: string | null; typeConfidence?: string | null };

function cleanCandidate(c: string): string {
  return c.split(' (')[0].trim();
}

export default function UncertainPlatesPage({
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
  const [retrainStatus, setRetrainStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [recognizeStatus, setRecognizeStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [openPicker, setOpenPicker] = useState<string | null>(null);
  const [customPlate, setCustomPlate] = useState('');
  const [model, setModel] = useState<any>(null);

  useEffect(() => {
    api.plateModel().then(setModel).catch(() => { /* ignore */ });
  }, []);

  const running = !!retrainStatus?.running || !!recognizeStatus?.running;
  useEffect(() => {
    let timer: any = null;
    const poll = async () => {
      try {
        const s = await api.plateRetrainStatus();
        setRetrainStatus({ running: s.running, startedAt: s.startedAt, pid: s.pid ?? null, log: s.log });
      } catch { /* ignore */ }
      try {
        const s = await api.plateRecognizeRunStatus();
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
        const res = await api.plateUncertain();
        const m = new Map<string, WeakInfo>();
        for (const it of res.items || []) {
          m.set(it.registryNo, {
            plate: it.plate ?? null,
            crops: it.crops,
            votes: it.votes,
            candidates: it.candidates,
            status: it.status,
            country: it.country ?? null,
            template: it.template ?? null,
            countryConfidence: it.countryConfidence ?? null,
            typeConfidence: it.typeConfidence ?? null,
          });
        }
        setWeakMap(m);
        setWeakAt(res.generatedAt ?? null);
      } catch { /* ignore */ }
      finally { setWeakLoaded(true); }
    })();
  }, []);

  const carById = new Map(cars.map((c) => [c.id, c]));

  const modelVersions = model && model.templates ? Object.keys(model.templates).length : 0;
  const modelInfo = model && model.after
    ? `Обучена на ${model.goldExamples} золотых номерах (platesmania и ручной ввод), ${modelVersions} версий номеров стран. Проверка на ${model.examples} машинах, которых модель не видела.`
    : null;
  const modelScores = model && model.before && model.after
    ? `Точных ответов до модели: ${model.before.exactPct}% (${model.before.exact} из ${model.examples}). После: ${model.after.exactPct}% (${model.after.exact}). Ошибка до 1 символа: ${model.before.within1Pct}% было, ${model.after.within1Pct}% стало.`
    : null;
  const stageScores = model?.stages
    ? `Ступени на ${model.stages.examples} машинах с фото: табличка найдена у ${model.stages.detectedPct}%, страна у ${model.stages.countryOkPct}%, версия номера у ${model.stages.templateOkPct}%. Точность ответов ${model.stages.beforePrecisionPct}% → ${model.stages.afterPrecisionPct}%, уверенных ответов ${model.stages.highConfidence} (точных ${model.stages.highExact}).`
    : null;

  const isTrusted = (c: Car) =>
    c.plate_source === 'manual' || c.plate_source === 'human' ||
    c.plate_source === 'platesmania' || c.source === 'platesmania';

  const items = cars.filter((c) => {
    if (hidden.has(c.id)) return false;
    if (isTrusted(c)) return false;
    if (mode === 'weak') {
      if (!weakMap.has(c.registry_no)) return false;
    } else {
      if (!c.plate) return false;
    }
    return true;
  });

  const weakCount = items.filter((c) => weakMap.has(c.registry_no)).length;

  const applyPlate = async (car: Car, plate: string) => {
    setBusy(true);
    try {
      let extra: Record<string, unknown> = {};
      try {
        const v = await api.validatePlate(plate, car.country || null);
        if (v.region && !(car.city)) extra = { city: v.region, city_source: 'plate' };
      } catch { /* ignore */ }
      await api.updateCar(car.id, { plate, country: car.country || undefined, ...extra });
      toast?.(`Сохранено: ${plate}`);
      setHidden((prev) => new Set(prev).add(car.id));
      setOpenPicker(null);
      setCustomPlate('');
      reload?.();
    } catch (e: any) {
      toast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const clearPlate = async (car: Car) => {
    if (!window.confirm('Снять распознанный номер с этой машины?')) return;
    setBusy(true);
    try {
      await api.updateCar(car.id, { plate: null });
      toast?.('Номер снят');
      setHidden((prev) => new Set(prev).add(car.id));
      reload?.();
    } catch (e: any) {
      toast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const retrain = async () => {
    setBusy(true);
    try {
      await api.retrainPlate();
      toast?.('Распознавание номеров запущено');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const reloadWeak = async () => {
    try {
      const res = await api.plateUncertain();
      const m = new Map<string, WeakInfo>();
      for (const it of res.items || []) {
        m.set(it.registryNo, {
          plate: it.plate ?? null,
          crops: it.crops,
          votes: it.votes,
          candidates: it.candidates,
          status: it.status,
        });
      }
      setWeakMap(m);
      setWeakAt(res.generatedAt ?? null);
    } catch { /* ignore */ }
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Распознавание номеров</div>
        <h1>Проверка номеров</h1>
        <p>
          Машины, номер которых распознан автоматически (OCR). Подтвердите номер, если он
          верный, или выберите правильный из кандидатов. Подтверждённые и исправленные
          номера не перезаписываются импортом и используются как эталон.
        </p>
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
            <div className="stat-label">отчёт OCR</div>
          </div>
        ) : null}
      </div>

      {modelInfo ? (
        <div className="panel" style={{ marginBottom: 20 }}>
          <div className="panel-body">
            <div className="eyebrow" style={{ marginBottom: 6 }}>Модель номеров</div>
            <p style={{ margin: '0 0 10px', fontSize: 13, opacity: 0.8 }}>{modelInfo}</p>
            <p style={{ margin: '0 0 8px', fontSize: 13 }}>{modelScores}</p>
            {stageScores ? <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>{stageScores}</p> : null}
          </div>
        </div>
      ) : null}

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
        <button className="btn btn--sm btn--ghost" onClick={retrain} disabled={busy || running}>
          Переобучить модель
        </button>
        <button className="btn btn--sm btn--ghost" onClick={async () => { setBusy(true); try { await api.plateRecognizeRun(); toast?.('Распознавание номеров запущено'); } catch (e:any){ toast?.(e.message||'Ошибка','error'); } finally { setBusy(false); } }} disabled={busy || running}>
          {recognizeStatus?.running ? 'Распознавание идёт…' : 'Перезапустить распознавание'}
        </button>
        <button className="btn btn--sm btn--ghost" onClick={reloadWeak} disabled={busy}>
          Обновить отчёт
        </button>
      </div>

      {mode === 'weak' && weakMap.size === 0 && weakLoaded ? (
        <div className="empty-state">
          <h3>Нет данных о неуверенных</h3>
          <p>Запустите распознавание номеров, чтобы получить список слабых совпадений.</p>
        </div>
      ) : null}

      {retrainStatus?.running ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Идёт обучение и распознавание номеров…</h3></div>
          <div className="panel-body">
            <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>
              {retrainStatus.log || 'Запуск…'}
            </pre>
          </div>
        </div>
      ) : null}
      {recognizeStatus?.running ? (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head"><h3>Идёт распознавание номеров…</h3></div>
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
        const guess = w?.plate && w.plate !== car.plate ? w.plate : null;
        const candidates = (w?.candidates || []).map(cleanCandidate).filter(Boolean);
        const uniqueCandidates = Array.from(new Set(candidates));
        return (
          <section className="panel" key={car.id} style={{ marginBottom: 20 }}>
            <div className="panel-head">
              <h2>
                <a href={`#/car/${car.id}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
                  {car.registry_no}
                </a>
              </h2>
              <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>
                {car.year} · {car.plate || '—'} · {car.plate_source || 'import'}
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
                Текущий номер: <b>{car.plate || '—'}</b>
                {w ? (
                  <span style={{ marginLeft: 12, fontSize: 12, opacity: 0.7 }}>
                    OCR: <b>{w.plate}</b>
                    {typeof w.crops === 'number' ? ` · кадров: ${w.crops}` : ''}
                    {typeof w.votes === 'number' ? ` · прочтений: ${w.votes}` : ''}
                    {w.status ? ` · ${w.status}` : ''}
                  </span>
                ) : null}
                {w && (w.country || w.template) ? (
                  <div style={{ marginTop: 6, fontSize: 12, opacity: 0.8 }}>
                    Страна: <b>{w.country || '—'}</b>
                    {w.countryConfidence ? ` (${w.countryConfidence})` : ''}
                    {' · '}Тип номера: <b>{w.template || '—'}</b>
                    {w.typeConfidence ? ` (${w.typeConfidence})` : ''}
                  </div>
                ) : null}
              </div>

              {uniqueCandidates.length > 0 ? (
                <>
                  <div style={{ fontSize: 12, textTransform: 'uppercase', opacity: 0.6, marginBottom: 6 }}>
                    Кандидаты OCR
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                    {uniqueCandidates.slice(0, 12).map((c) => (
                      <button
                        key={c}
                        className="btn btn--sm btn--ghost"
                        disabled={busy}
                        onClick={() => applyPlate(car, c)}
                        title="Записать этот номер"
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}

              <div className="button-row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                {guess ? (
                  <button
                    className="btn btn--sm btn--primary"
                    disabled={busy}
                    onClick={() => applyPlate(car, guess)}
                  >
                    Принять: {guess}
                  </button>
                ) : null}
                {car.plate ? (
                  <button
                    className={guess ? 'btn btn--sm btn--ghost' : 'btn btn--sm btn--primary'}
                    disabled={busy}
                    onClick={() => applyPlate(car, car.plate!)}
                  >
                    Подтвердить {car.plate}
                  </button>
                ) : null}
                <button
                  className="btn btn--sm btn--ghost"
                  disabled={busy}
                  onClick={() => setOpenPicker(openPicker === car.id ? null : car.id)}
                >
                  Ввести другой
                </button>
              </div>

              {openPicker === car.id ? (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  <input
                    className="input"
                    style={{ width: 220 }}
                    value={customPlate}
                    onChange={(e) => setCustomPlate(e.target.value)}
                    placeholder="Номер"
                  />
                  <button
                    className="btn btn--sm btn--primary"
                    disabled={busy || !customPlate.trim()}
                    onClick={() => applyPlate(car, customPlate.trim())}
                  >
                    Записать
                  </button>
                </div>
              ) : null}

              <div className="button-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <a className="btn btn--ghost btn--sm" href={`#/car/${car.id}`}>Открыть карточку</a>
                {car.plate ? (
                  <button className="btn btn--sm btn--ghost" onClick={() => clearPlate(car)} disabled={busy}>
                    Снять номер
                  </button>
                ) : null}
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
