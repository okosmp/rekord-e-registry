import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DisputedResponse, JunkTrainStatus } from '../types';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';
import Lightbox from './Lightbox';

const fmtPct = (v: number | null | undefined) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : '—');
const fmtNum = (v: number | null | undefined) => (typeof v === 'number' ? v.toFixed(3) : '—');
const fmtDate = (iso: string | null | undefined) => (iso ? iso.slice(0, 16).replace('T', ' ') : '—');

export default function DisputedPhotosPage({
  toast,
  reload,
}: {
  toast?: (msg: string, tone?: 'ok' | 'error') => void;
  reload?: () => void;
}) {
  const [data, setData] = useState<DisputedResponse | null>(null);
  const [status, setStatus] = useState<JunkTrainStatus | null>(null);
  const [recognizeStatus, setRecognizeStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [loadError, setLoadError] = useState('');
  const [failed, setFailed] = useState<Set<number>>(new Set());
  const [sortMode, setSortMode] = useState<'level' | 'date' | 'id'>('level');
  const anchorRef = useRef<number | null>(null);
  const shiftRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const res = await api.disputedPhotos();
      setData(res);
      setLoadError('');
    } catch (e: any) {
      setLoadError(e.message || 'Не удалось загрузить спорные фото');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const s = await api.junkTrainStatus();
        if (alive) setStatus(s);
      } catch { /* модель ещё не обучалась */ }
      try {
        const s = await api.junkRecognizeStatus();
        if (alive) setRecognizeStatus(s);
      } catch { /* ignore */ }
    };
    poll();
    const timer = setInterval(poll, 1500);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  const items = data?.items || [];
  const running = !!status?.running || !!recognizeStatus?.running;

  const sortedItems = useMemo(() => {
    const copy = [...items];
    if (sortMode === 'level') {
      copy.sort((a, b) => {
        const pa = typeof a.probability === 'number' ? a.probability : -1;
        const pb = typeof b.probability === 'number' ? b.probability : -1;
        if (pb !== pa) return pb - pa;
        const da = a.disputed_at || '';
        const db = b.disputed_at || '';
        if (db !== da) return db.localeCompare(da);
        return b.id - a.id;
      });
    } else if (sortMode === 'date') {
      copy.sort((a, b) => {
        const da = a.disputed_at || '';
        const db = b.disputed_at || '';
        if (db !== da) return db.localeCompare(da);
        return b.id - a.id;
      });
    } else {
      copy.sort((a, b) => b.id - a.id);
    }
    return copy;
  }, [items, sortMode]);
  const wasRunningRef = useRef(false);

  // Когда обучение и сканирование закончились, обновляем очередь и счётчики.
  useEffect(() => {
    if (wasRunningRef.current && !running) {
      load();
      reload?.();
      const job = status?.job;
      if (job?.error) toast?.(`Сканирование: ${job.error}`, 'error');
      else if (job?.scan) {
        toast?.(
          `Фото просканированы: ${job.scan.scored}. Новых кандидатов: ${job.scan.added}.`,
        );
      }
    }
    wasRunningRef.current = running;
  }, [running, status?.job, recognizeStatus?.log, load, reload, toast]);

  useEffect(() => {
    if (!data) return;
    const ids = new Set(data.items.map((p) => p.id));
    setSelected((prev) => {
      const next = new Set<number>();
      for (const id of prev) if (ids.has(id)) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, [data]);

  const selectedIds = useMemo(
    () => sortedItems.filter((p) => selected.has(p.id)).map((p) => p.id),
    [sortedItems, selected],
  );

  const lightboxPhotos = useMemo(
    () => sortedItems.map((p) => ({
      url: photoSrc(p.url),
      caption: `#${p.id} · ${p.registry_no || 'без машины'}${p.plate ? ` · ${p.plate}` : ''}` +
        (p.reason ? ` — почему спорное: ${p.reason}` : ''),
    })),
    [sortedItems],
  );

  const toggle = (id: number) => {
    anchorRef.current = id;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Shift+клик выделяет диапазон от прошлого выбранного фото до этого — как в проводнике.
  const selectRangeTo = (id: number) => {
    const idx = sortedItems.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const anchorId = anchorRef.current;
    const a = anchorId != null ? sortedItems.findIndex((p) => p.id === anchorId) : -1;
    if (a < 0) {
      anchorRef.current = id;
      setSelected(new Set([id]));
      return;
    }
    const [lo, hi] = a < idx ? [a, idx] : [idx, a];
    const next = new Set<number>();
    for (let k = lo; k <= hi; k += 1) next.add(sortedItems[k].id);
    setSelected(next);
  };

  const selectAll = () => {
    anchorRef.current = sortedItems.length ? sortedItems[0].id : null;
    setSelected(new Set(sortedItems.map((p) => p.id)));
  };
  const clearSelection = () => {
    anchorRef.current = null;
    setSelected(new Set());
  };

  const removeSelected = async () => {
    if (!selectedIds.length || busy) return;
    const ok = window.confirm(
      `Удалить выбранные: ${selectedIds.length} фото? Они будут скрыты из реестра, но запись и файлы сохранятся. ` +
      'Это будет вашей ручной оценкой для следующего обучения модели.'
    );
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.deleteDisputed(selectedIds);
      toast?.(`Удалено выбранных: ${r.hidden ?? r.deleted}. Пропущено: ${r.skipped ?? 0}. Ответ сохранён.`);
      setSelected(new Set());
      setLightbox(null);
      await load();
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка удаления', 'error');
    } finally {
      setBusy(false);
    }
  };

  const restoreSelected = async () => {
    if (!selectedIds.length || busy) return;
    setBusy(true);
    try {
      const r = await api.restoreDisputed(selectedIds);
      toast?.(`Вернуто в реестр: ${r.restored}. Пропущено: ${r.skipped ?? 0}. Ответ сохранён.`);
      setSelected(new Set());
      setLightbox(null);
      await load();
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка возврата', 'error');
    } finally {
      setBusy(false);
    }
  };

  const retrain = async () => {
    setBusy(true);
    try {
      await api.retrainJunk();
      toast?.('Обучение модели и сканирование фото запущены');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const recognize = async () => {
    setBusy(true);
    try {
      await api.junkRecognize();
      toast?.('Сканирование спорных фото запущено');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const model = status?.report || data?.model || null;
  const labels = data?.labels;
  const job = status?.job || null;

  const reasonText = (p: any) => p.reason || 'Причина ранее не зафиксирована';
  const isUnknownReason = (p: any) => {
    const r = p.reason;
    if (!r) return true;
    if (r === 'Причина ранее не зафиксирована' || r === 'Конкретная причина не установлена') return true;
    if (r.toLowerCase().includes('подозрительные признаки')) return true;
    return false;
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Чистка фотографий</div>
        <h1>Спорные фото</h1>
        <p>
          Здесь собраны спорные фотографии: каждая отмечена причиной, по которой она
          попала в очередь. Модель ничего не скрывает сама. Проверьте снимок и только после
          вашего решения нажмите «Подтвердить мусор» или «Оставить нужным». Каждый ответ
          сохраняется для следующего обучения.
        </p>
        <p>
          Причина указана у каждой фотографии, но это не окончательный вывод: качество,
          ракурс и принадлежность фотографии оцениваете вы. Rekord на заднем плане, интерьер
          или деталь не являются автоматическим основанием для отказа. Shift+клик выделяет диапазон.
        </p>
      </div>

      <div className="statstrip" style={{ marginBottom: 24 }}>
        <div className="stat">
          <div className="stat-value">{items.length}</div>
          <div className="stat-label">на проверке</div>
        </div>
        <div className="stat">
          <div className="stat-value">{labels ? labels.keep : '—'}</div>
          <div className="stat-label">нужных фото</div>
        </div>
        <div className="stat">
          <div className="stat-value">{labels ? labels.junk : '—'}</div>
          <div className="stat-label">мусора</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data?.manual?.restored ?? 0}</div>
          <div className="stat-label">возвращено в реестр из очереди</div>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 20 }}>
        <div className="panel-head">
          <h3>Модель распознавания мусора</h3>
          <button className="btn btn--sm btn--ghost" onClick={retrain} disabled={busy || running}>
            {running ? 'Идёт обучение и сканирование…' : 'Переобучить и просканировать'}
          </button>
          <button className="btn btn--sm btn--ghost" onClick={recognize} disabled={busy || running}>
            {recognizeStatus?.running ? 'Распознавание идёт…' : 'Перезапустить распознавание'}
          </button>
        </div>
        <div className="panel-body">
          {model ? (
            <>
              <p style={{ margin: '0 0 8px', fontSize: 13 }}>
                Обучена {fmtDate(model.trainedAt)} на ваших ответах: {labels?.total ?? model.labels} фото
                (мусор {labels?.junk ?? model.junk}, нужные {labels?.keep ?? model.keep}).
              </p>
              <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>
                Проверка по машинам ({model.folds ?? '—'} фолдов): AUC {fmtNum(model.oofAuc ?? model.foldAuc)},
                точность {fmtPct(model.oofAccuracy)}, порог {model.threshold ?? '—'}. Мусор при этом пороге:
                точность {fmtPct(model.oofPrecisionJunk)}, полнота {fmtPct(model.oofRecallJunk)}.
              </p>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 13, opacity: 0.8 }}>
              Модель ещё не обучена. Она обучится автоматически после первого ответа.
            </p>
          )}

          {job ? (
            <div className="junk-job">
              <div className="junk-job-head">
                <span>{job.label || (running ? 'Работа…' : 'Готово')}</span>
                {running && typeof job.percent === 'number' ? (
                  <span className="mono muted" style={{ fontSize: 12 }}>{job.percent}%</span>
                ) : null}
              </div>
              {running && typeof job.percent === 'number' ? (
                <div className="progress" role="progressbar" aria-valuenow={job.percent} aria-valuemin={0} aria-valuemax={100}>
                  <div className="progress-bar" style={{ width: `${Math.max(0, Math.min(100, job.percent))}%` }} />
                </div>
              ) : null}
              {job.error ? <p className="junk-job-error">Ошибка: {job.error}</p> : null}
              {!running && job.scan ? (
                <p className="junk-job-summary">
                  Последнее сканирование: оценено {job.scan.scored} фото, новых рекомендаций {job.scan.added},
                  без эмбеддинга/оценки {job.scan.missing}. Порог высокой рекомендации {fmtNum(job.scan.threshold)},
                  сомнительные рекомендации — от {fmtNum(job.scan.autoThreshold)}.
                </p>
              ) : null}
              {job.finishedAt ? (
                <div className="mono muted" style={{ fontSize: 11, marginTop: 4 }}>
                  обновлено {fmtDate(job.finishedAt)} UTC
                </div>
              ) : null}
            </div>
          ) : null}

          {running ? (
            <pre
              className="mono"
              style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto', margin: '12px 0 0' }}
            >
              {status?.log || recognizeStatus?.log || 'Запуск…'}
            </pre>
          ) : null}
        </div>
      </div>

      {loadError && !data ? (
        <div className="empty-state">
          <h3>Не удалось загрузить</h3>
          <p>{loadError}</p>
          <button className="btn" onClick={load}>Повторить запрос</button>
        </div>
      ) : null}

      {data ? (
        <>
          <div className="disputed-toolbar">
            <button className="btn btn--sm btn--ghost" onClick={selectAll} disabled={busy || !items.length}>
              Выбрать все
            </button>
            <button className="btn btn--sm btn--ghost" onClick={clearSelection} disabled={busy || !selectedIds.length}>
              Снять выбор
            </button>
            <button
              className="btn btn--sm btn--ghost"
              onClick={() => {
                const ids = sortedItems.filter((p) => failed.has(p.id)).map((p) => p.id);
                if (!ids.length) return;
                setSelected((prev) => {
                  const n = new Set(prev);
                  for (const id of ids) n.add(id);
                  return n;
                });
                toast?.(`Выбрано битых фото: ${ids.length}`);
              }}
              disabled={busy || !failed.size}
              title="Выбрать все фото, которые не загрузились"
            >
              Выбрать битые ({failed.size})
            </button>
            <label className="mono muted" style={{ fontSize: 12 }}>
              сортировка:
              <select value={sortMode} onChange={(e) => setSortMode(e.target.value as any)} style={{ marginLeft: 6 }}>
                <option value="level">по уровню спорности</option>
                <option value="date">по дате</option>
                <option value="id">по номеру</option>
              </select>
            </label>
            <span className="mono muted" style={{ fontSize: 12 }}>
              выбрано: {selectedIds.length}
            </span>
            <span className="muted" style={{ fontSize: 11 }}>
              Shift+клик — выделить диапазон
            </span>
            <span style={{ flex: 1 }} />
            <button
              className="btn btn--sm btn--primary"
              onClick={restoreSelected}
              disabled={busy || !selectedIds.length}
              title="Подтвердить, что выбранные фотографии нужны, и сохранить ваши ответы для обучения"
            >
              Вернуть в реестр ({selectedIds.length})
            </button>
            <button
              className="btn btn--sm btn--danger"
              onClick={removeSelected}
              disabled={busy || !selectedIds.length}
              title="Подтвердить мусор и скрыть выбранные фотографии; решение обратимо через восстановление"
            >
              Удалить выбранные ({selectedIds.length})
            </button>
          </div>

          {items.length === 0 ? (
            <div className="empty-state">
              <h3>Спорных фото нет</h3>
              <p>Здесь появятся фотографии, отмеченные как спорные.</p>
            </div>
          ) : (
            <div className="disputed-grid">
              {sortedItems.map((p, idx) => {
                const isSel = selected.has(p.id);
                const unknown = isUnknownReason(p);
                return (
                  <div className={`disputed-card ${isSel ? 'is-selected' : ''} ${unknown ? 'disputed-card--unconfirmed' : ''}`} key={p.id}>
                    <label className="disputed-check" title="Выбрать фото (Shift+клик — диапазон)">
                      <input
                        type="checkbox"
                        checked={isSel}
                        onMouseDown={(e) => { shiftRef.current = e.shiftKey; }}
                        onClick={(e) => {
                          if (e.shiftKey) {
                            e.preventDefault();
                            selectRangeTo(p.id);
                          }
                        }}
                        onChange={(e) => {
                          const shift = shiftRef.current || (e.nativeEvent as MouseEvent).shiftKey === true;
                          shiftRef.current = false;
                          if (shift) selectRangeTo(p.id);
                          else toggle(p.id);
                        }}
                        aria-label={`Выбрать фото ${p.id}`}
                      />
                    </label>
                    <button
                      type="button"
                      className="disputed-thumb"
                      onClick={(e) => {
                        if (e.shiftKey) {
                          e.preventDefault();
                          selectRangeTo(p.id);
                        } else {
                          setLightbox(idx);
                        }
                      }}
                      title={eShiftTitle}
                    >
                      {failed.has(p.id) ? (
                        <div className="disputed-thumb-broken" title="Фото не загрузилось (битая ссылка или удалённый файл)">
                          <span>не загрузилось</span>
                        </div>
                      ) : (
                        <img
                          src={photoSrc(p.url)}
                          alt={`Фото ${p.id}`}
                          loading="lazy"
                          onError={() => setFailed((prev) => {
                            const n = new Set(prev); n.add(p.id); return n;
                          })}
                        />
                      )}
                    </button>
                    <div
                      className="disputed-meta"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('a')) return;
                        if (e.shiftKey) {
                          e.preventDefault();
                          selectRangeTo(p.id);
                        } else {
                          toggle(p.id);
                        }
                      }}
                      title="Клик — выбрать фото, Shift+клик — выделить диапазон"
                    >
                      <div className="mono" style={{ fontSize: 11, opacity: 0.65 }}>#{p.id}</div>
                      {p.registry_no && p.car_id ? (
                        <a href={`#/car/${p.car_id}`}>{p.registry_no}</a>
                      ) : (
                        <span className="muted">машина неизвестна</span>
                      )}
                      <div className="muted" style={{ fontSize: 11 }}>
                        {p.plate || 'без номера'} · {p.year || '—'}
                      </div>
                    </div>
                    <div
                      className={`disputed-reason ${unknown ? 'disputed-reason--unknown' : ''}`}
                      title={reasonText(p)}
                      onClick={(e) => {
                        if (e.shiftKey) {
                          e.preventDefault();
                          selectRangeTo(p.id);
                        } else {
                          toggle(p.id);
                        }
                      }}
                    >
                      <div className="disputed-reason-label">
                        {reasonText(p)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : !loadError ? (
        <p className="mono muted" style={{ fontSize: 12, letterSpacing: '0.1em' }}>ЗАГРУЗКА…</p>
      ) : null}

      {lightbox !== null && lightboxPhotos.length ? (
        <Lightbox
          photos={lightboxPhotos}
          startIndex={lightbox}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}

const eShiftTitle = 'Открыть на весь экран (Shift+клик — выделить диапазон)';
