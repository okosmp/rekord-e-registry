import { useEffect, useMemo, useState } from 'react';
import type { Car } from '../types';
import { photoSrc } from '../lib/photoUrl';
import Lightbox from './Lightbox';

type PhotoItem = {
  id: number;
  type?: string;
  url: string;
  car_id: string;
  registry_no: string;
  plate: string | null;
  ocr_plate?: string | null;
  status?: string;
  candidates?: { id: string; registry_no: string; plate: string; dist: number }[];
  source_url?: string | null;
  caption?: string | null;
  kind?: string | null;
  year?: number | null;
  series?: string | null;
  body?: string | null;
  color?: string | null;
  source?: string | null;
  source_id?: string | null;
  hidden?: boolean;
  hidden_reason?: string | null;
  disputed?: boolean;
  disputed_reason?: string | null;
  reviewed?: boolean;
  reason?: string | null;
  phash?: string | null;
};

type CrossGroup = { id: number; phash: string; status: string; photos: PhotoItem[] };

export default function PhotoReviewPage({
  cars,
  toast,
  reload,
}: {
  cars: Car[];
  toast?: (msg: string, tone?: 'ok' | 'error') => void;
  reload?: () => void;
}) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'attribution' | 'junk'>('attribution');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [manualTarget, setManualTarget] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [lightbox, setLightbox] = useState<{ photos: PhotoItem[]; index: number } | null>(null);
  const [showTech, setShowTech] = useState<Record<number, boolean>>({});

  const carById = useMemo(() => new Map(cars.map((c) => [c.id, c])), [cars]);
  const carByRegistry = useMemo(() => new Map(cars.map((c) => [c.registry_no, c])), [cars]);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/photo-review');
      const j = await r.json();
      if (!r.ok || j?.ok === false) throw new Error(j?.error || 'ошибка загрузки');
      setData(j);
      setErr('');
    } catch (e: any) {
      setErr(e.message || 'ошибка');
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const resolveCar = (value: string): Car | null => {
    const v = value.trim();
    if (!v) return null;
    const byReg = carByRegistry.get(v);
    if (byReg) return byReg;
    const q = v.toUpperCase().replace(/\s+/g, '');
    return cars.find((c) => String(c.plate || '').toUpperCase().replace(/\s+/g, '') === q && q.length > 3) || null;
  };

  const post = async (url: string, body: any) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok || j?.ok === false) throw new Error(j?.error || `Ошибка ${r.status}`);
    return j;
  };

  const toggle = (id: number, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  };

  const crossGroups: CrossGroup[] = data?.crossGroups || [];
  const ocrItems: PhotoItem[] = data?.ocrItems || [];
  const disputedItems: PhotoItem[] = data?.disputedItems || [];
  const hiddenItems: PhotoItem[] = data?.hiddenItems || [];
  const decisions: any[] = data?.decisions || [];
  const summary = data?.summary || {};

  const openGroups = crossGroups.filter((g) => g.status === 'open');
  const ocrUnreviewed = ocrItems.filter((x) => !x.reviewed && !x.hidden);
  const disputedUnreviewed = disputedItems.filter((x) => !x.reviewed);

  const attributionCount = openGroups.reduce((a, g) => a + g.photos.length, 0) + ocrUnreviewed.length;
  const junkCount = disputedUnreviewed.length;

  const verifyOne = async (photoId: number) => {
    await post('/api/photo-review/verify', { photo_id: photoId });
  };

  const moveOne = async (photoId: number, toCar: string) => {
    await post('/api/repair/move', { photo_id: photoId, to_car: toCar });
  };

  const recordDecision = async (photoId: number, action: string, note?: string) => {
    await post('/api/photo-review/decision', { photo_id: photoId, action, note });
  };

  const hideDuplicate = async (photoId: number, originalId?: number) => {
    const reason = `duplicate of photo #${originalId || ''}`;
    await post('/api/photo-review/hide-duplicate', { photo_id: photoId, original_photo_id: originalId, reason });
  };

  const restoreHiddenOne = async (photoId: number) => {
    await post('/api/photo-review/restore-hidden', { photo_id: photoId });
  };

  const undoLast = async () => {
    if (!window.confirm('Отменить последнее действие?')) return;
    try {
      await post('/api/photo-review/undo', {});
      toast?.('Последнее действие отменено');
      await load();
      reload?.();
    } catch (e: any) { toast?.(e.message || 'Ошибка отмены', 'error'); }
  };

  const bulkVerify = async () => {
    if (selected.size === 0) return;
    if (!window.confirm(`Подтвердить правильную привязку для ${selected.size} фото?`)) return;
    setBusy(true);
    try {
      for (const id of selected) await verifyOne(id);
      toast?.(`Подтверждено: ${selected.size}`);
      setSelected(new Set());
      await load();
      reload?.();
    } catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
    setBusy(false);
  };

  const renderCarInfo = (p: PhotoItem) => {
    const car = carById.get(String(p.car_id));
    return (
      <div style={{ fontSize: 13, color: '#333', lineHeight: 1.5, marginTop: 6 }}>
        <div><strong>Сейчас фото привязано к карточке {p.registry_no}</strong></div>
        <div>Номер авто в карточке: {p.plate || '—'}</div>
        <div>Год · серия · кузов · цвет: {p.year || '—'} · {p.series || '—'} · {p.body || '—'} · {p.color || '—'}</div>
        <div>Источник: {p.source || '—'}</div>
        {p.caption ? <div>Подпись: {p.caption}</div> : null}
      </div>
    );
  };

  const renderTech = (p: PhotoItem) => (
    <details style={{ marginTop: 6, fontSize: 11, color: '#666' }} open={!!showTech[p.id]}>
      <summary style={{ cursor: 'pointer' }} onClick={() => setShowTech((s) => ({ ...s, [p.id]: !s[p.id] }))}>Технические подробности</summary>
      <div>Фото #{p.id} · source_id: {p.source_id || '—'}</div>
      <div>URL: {p.url}</div>
      {p.phash ? <div>pHash: {p.phash}</div> : null}
      {p.ocr_plate ? <div>Распознанный номер: {p.ocr_plate}</div> : null}
      {p.hidden ? <div>Скрыто: {p.hidden_reason || '—'}</div> : null}
      {p.disputed ? <div>Спорное: {p.disputed_reason || '—'}</div> : null}
    </details>
  );

  const attributionReason = (p: PhotoItem, inCross: boolean) => {
    if (inCross) return 'Это же изображение встречается у нескольких карточек автомобилей. Нужно решить, какой карточке оно принадлежит.';
    if (p.ocr_plate && p.plate && p.ocr_plate !== p.plate) {
      return `На фотографии распознан номер «${p.ocr_plate}», а в карточке указан номер «${p.plate}». Возможно, фото привязано не к той машине.`;
    }
    return 'Есть сомнение в правильности привязки фотографии к карточке.';
  };

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">Проверка фотографий</div>
        <h1>Проверка фотографий</h1>
        <p>Две независимые задачи: проверить, правильно ли фото привязано к машине, и проверить, не является ли фото посторонним (мусором).</p>
      </div>

      {err ? <div className="form-error" style={{ marginTop: 16 }}>{err}</div> : null}
      {loading ? <p style={{ marginTop: 16 }}>Загрузка…</p> : null}

      <datalist id="car-registry-list">
        {cars.map((c) => <option key={c.id} value={c.registry_no} label={c.plate || ''} />)}
      </datalist>

      <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12 }}>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>К ПРОВЕРКЕ ПРИВЯЗКИ</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{attributionCount}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>К ПРОВЕРКЕ НА МУСОР</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{junkCount}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>ПРОВЕРЕНО</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.checked ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>НЕРАЗРЕШЁННЫХ</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.unresolved ?? 0}</div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16, padding: 12, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button className={`btn btn--sm ${tab === 'attribution' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setTab('attribution')}>
          Привязка к машине ({attributionCount})
        </button>
        <button className={`btn btn--sm ${tab === 'junk' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setTab('junk')}>
          Проверка на мусор ({junkCount})
        </button>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={bulkVerify} disabled={selected.size === 0 || busy}>
            Подтвердить выбранные ({selected.size})
          </button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={undoLast} disabled={busy}>Отменить последнее</button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={load} disabled={busy}>Обновить</button>
        </div>
      </div>

      <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
        {tab === 'attribution' ? (
          <>
            {openGroups.map((g) => {
              const visiblePhotos = (g.photos || []).filter((p) => !p.reviewed && !p.hidden && !p.disputed);
              if (visiblePhotos.length === 0) return null;
              return (
              <div key={g.id} className="card" style={{ padding: 12 }}>
                <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>
                  Группа #{g.id}: похожие изображения (pHash {g.phash || '—'}). pHash — только повод сравнить: проверьте файлы глазами.
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 12 }}>
                  {visiblePhotos.map((p, idx) => (
                    <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, borderRadius: 4 }}>
                      <input type="checkbox" checked={selected.has(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} style={{ marginBottom: 6 }} />
                      <img src={photoSrc(p.url)} alt="" style={{ width: '100%', height: 200, objectFit: 'contain', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: visiblePhotos, index: idx })} />
                      <div style={{ marginTop: 6, fontSize: 12, color: '#a00' }}>{attributionReason(p, true)}</div>
                      <div style={{ marginTop: 4, fontSize: 12, color: '#333', lineHeight: 1.5 }}>
                        <div><strong>Фото #{p.id}</strong>{p.kind ? ` · ${p.kind}` : ''}</div>
                        <div style={{ wordBreak: 'break-all' }}>URL: {p.url}</div>
                        <div>Источник фото: {p.source || '—'}</div>
                      </div>
                      {renderCarInfo(p)}
                      <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                          setBusy(true);
                          try { await verifyOne(p.id); toast?.('Привязка подтверждена'); await load(); reload?.(); }
                          catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                          setBusy(false);
                        }}>Это фото действительно этой машины</button>
                        {g.photos.filter((x) => x.id !== p.id).map((orig) => (
                          <button key={orig.id} className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            setBusy(true);
                            try {
                              if (!window.confirm(`Скрыть фото #${p.id} как дубль фото #${orig.id}? Фото исчезнет из карточки, но запись, файл, URL и метаданные сохранятся. Действие можно отменить кнопкой «Отменить последнее».`)) { setBusy(false); return; }
                              await hideDuplicate(p.id, orig.id); toast?.('Дубль скрыт; запись и файл сохранены'); await load(); reload?.();
                            }
                            catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>Удалить выбранные как дубль #{orig.id}</button>
                        ))}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', width: '100%' }}>
                          <input list="car-registry-list" placeholder="Реестровый номер правильной машины" value={manualTarget[p.id] || ''} onChange={(e) => setManualTarget((prev) => ({ ...prev, [p.id]: e.target.value }))} style={{ maxWidth: 240, fontSize: 12 }} disabled={busy} />
                          <button className="btn" style={{ fontSize: 12 }} disabled={busy || !(manualTarget[p.id] || '').trim()} onClick={async () => {
                            const car = resolveCar(manualTarget[p.id] || '');
                            if (!car) { toast?.('Карточка не найдена', 'error'); return; }
                            if (!window.confirm(`Перенести фото #${p.id} в карточку ${car.registry_no}?`)) return;
                            setBusy(true);
                            try { await moveOne(p.id, car.id); toast?.('Фото перенесено'); await load(); reload?.(); }
                            catch (e: any) { toast?.(e.message || 'Ошибка переноса', 'error'); }
                            setBusy(false);
                          }}>Фото от другой машины → перенести</button>
                        </div>
                        <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                          setBusy(true);
                          try { await recordDecision(p.id, 'unresolved', 'Несколько машин / неясно'); toast?.('Оставлено нерешённым'); await load(); }
                          catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                          setBusy(false);
                        }}>На фото несколько машин / неясно</button>
                        <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                          setBusy(true);
                          try { await recordDecision(p.id, 'unresolved', 'Не могу определить'); toast?.('Оставлено нерешённым'); await load(); }
                          catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                          setBusy(false);
                        }}>Не могу определить</button>
                      </div>
                      {renderTech(p)}
                    </div>
                  ))}
                </div>
              </div>
              );
            })}
            {ocrUnreviewed.length > 0 ? (
              <div className="card" style={{ padding: 12 }}>
                <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>Номер на фото не совпадает с номером в карточке</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {ocrUnreviewed.map((p) => (
                    <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, display: 'grid', gridTemplateColumns: '160px 1fr', gap: 12 }}>
                      <img src={photoSrc(p.url)} alt="" style={{ width: 160, height: 120, objectFit: 'contain', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: [p], index: 0 })} />
                      <div>
                        <div style={{ fontSize: 12, color: '#a00', marginBottom: 4 }}>{attributionReason(p, false)}</div>
                        {renderCarInfo(p)}
                        {p.candidates && p.candidates.length > 0 ? (
                          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ fontSize: 12, color: '#555' }}>Возможные правильные карточки (сравните фото):</div>
                            {p.candidates.map((c) => {
                              const candCar = carById.get(String(c.id));
                              const candPhoto = candCar?.photos?.[0]?.url;
                              return (
                                <div key={c.id} style={{ display: 'grid', gridTemplateColumns: '64px 1fr', gap: 8, border: '1px solid var(--line)', padding: 6, borderRadius: 4 }}>
                                  <img src={photoSrc(candPhoto || '')} alt="" style={{ width: 64, height: 48, objectFit: 'cover', background: '#222' }} />
                                  <div>
                                    <div style={{ fontSize: 12 }}><strong>{c.registry_no}</strong> · номер {c.plate || '—'}</div>
                                    {candCar ? <div style={{ fontSize: 11, color: '#666' }}>{candCar.year} · {candCar.series} · {candCar.body} · {candCar.color_name || candCar.color_simple || '—'}</div> : null}
                                    <button className="btn btn-ghost" style={{ fontSize: 12, marginTop: 4 }} disabled={busy} onClick={async () => {
                                      if (!window.confirm(`Перенести фото #${p.id} в карточку ${c.registry_no}?`)) return;
                                      setBusy(true);
                                      try { await moveOne(p.id, c.id); toast?.('Фото перенесено'); await load(); reload?.(); }
                                      catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                                      setBusy(false);
                                    }}>Фото от другой машины → перенести сюда</button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                        <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            setBusy(true);
                            try { await verifyOne(p.id); toast?.('Привязка подтверждена'); await load(); reload?.(); }
                            catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>Это фото действительно этой машины</button>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                            <input list="car-registry-list" placeholder="Реестровый номер правильной машины" value={manualTarget[p.id] || ''} onChange={(e) => setManualTarget((prev) => ({ ...prev, [p.id]: e.target.value }))} style={{ maxWidth: 240, fontSize: 12 }} disabled={busy} />
                            <button className="btn" style={{ fontSize: 12 }} disabled={busy || !(manualTarget[p.id] || '').trim()} onClick={async () => {
                              const car = resolveCar(manualTarget[p.id] || '');
                              if (!car) { toast?.('Карточка не найдена', 'error'); return; }
                              if (!window.confirm(`Перенести фото #${p.id} в карточку ${car.registry_no}?`)) return;
                              setBusy(true);
                              try { await moveOne(p.id, car.id); toast?.('Фото перенесено'); await load(); reload?.(); }
                              catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                              setBusy(false);
                            }}>Перенести</button>
                          </div>
                          <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            setBusy(true);
                            try { await recordDecision(p.id, 'unresolved', 'Несколько машин / неясно'); toast?.('Оставлено нерешённым'); await load(); }
                            catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>На фото несколько машин / неясно</button>
                          <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            setBusy(true);
                            try { await recordDecision(p.id, 'unresolved', 'Не могу определить'); toast?.('Оставлено нерешённым'); await load(); }
                            catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>Не могу определить</button>
                        </div>
                        {renderTech(p)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {openGroups.length === 0 && ocrUnreviewed.length === 0 ? (
              <div className="empty-state" style={{ marginTop: 20 }}>
                <h3>Нет задач по привязке</h3>
                <p>В выбранном фильтре фотографий не найдено.</p>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {disputedUnreviewed.length > 0 ? (
              <div className="card" style={{ padding: 12 }}>
                <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>Фотографии, которые модель считает посторонними (только рекомендация, не факт)</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {disputedUnreviewed.map((p) => (
                    <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, display: 'grid', gridTemplateColumns: '160px 1fr', gap: 12 }}>
                      <img src={photoSrc(p.url)} alt="" style={{ width: 160, height: 120, objectFit: 'contain', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: [p], index: 0 })} />
                      <div>
                        <div style={{ fontSize: 12, color: '#a00', marginBottom: 4 }}>
                          {p.disputed_reason || 'Модель предполагает, что это не Opel Rekord. Это не установленный факт.'}
                        </div>
                        {renderCarInfo(p)}
                        <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            setBusy(true);
                            try {
                              await post('/api/photos/disputed/restore', { ids: [p.id] });
                              await post('/api/photo-review/decision', { photo_id: p.id, action: 'keep', note: 'Это Opel Rekord — оставить' });
                              toast?.('Фото оставлено в реестре');
                              await load(); reload?.();
                            } catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>Вернуть в реестр</button>
                          <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            if (!window.confirm(`Отметить фото #${p.id} как мусор и удалить из реестра?`)) return;
                            setBusy(true);
                            try {
                              await post('/api/photos/disputed/delete', { ids: [p.id] });
                              toast?.('Фото отмечено как мусор');
                              await load(); reload?.();
                            } catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>Удалить выбранные</button>
                          <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                            setBusy(true);
                            try { await recordDecision(p.id, 'unresolved', 'Не уверен'); toast?.('Оставлено нерешённым'); await load(); }
                            catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                            setBusy(false);
                          }}>Не уверен</button>
                        </div>
                        {renderTech(p)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="empty-state" style={{ marginTop: 20 }}>
                <h3>Нет фотографий на проверку мусора</h3>
                <p>Модель не сформировала рекомендаций или все они уже проверены.</p>
              </div>
            )}
          </>
        )}

        {hiddenItems.length > 0 ? (
          <div className="card" style={{ padding: 12 }}>
            <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>Скрытые фотографии, требующие проверки</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {hiddenItems.filter((x) => !x.reviewed).map((p) => (
                <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
                  <img src={photoSrc(p.url)} alt="" style={{ width: 120, height: 90, objectFit: 'contain', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: [p], index: 0 })} />
                  <div>
                    {renderCarInfo(p)}
                    <div style={{ fontSize: 12, color: '#666', marginTop: 6 }}>Скрытые фото не переносятся до восстановления.</div>
                    <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
                        setBusy(true);
                        try { await restoreHiddenOne(p.id); toast?.('Фото восстановлено'); await load(); reload?.(); }
                        catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                        setBusy(false);
                      }}>Восстановить из скрытых</button>
                    </div>
                    {renderTech(p)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {decisions.length > 0 ? (
        <div style={{ marginTop: 24 }}>
          <h2 style={{ fontSize: 18, marginBottom: 8 }}>История решений</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {decisions.slice(0, 20).map((d: any, i: number) => (
              <div key={i} className="mono" style={{ fontSize: 12, borderBottom: '1px solid var(--line)', padding: '4px 0' }}>
                {d.ts} · фото #{d.photo_id} · {d.action} {d.target_car ? `→ ${d.target_car}` : ''} {d.note ? `· ${d.note}` : ''}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {lightbox ? (
        <Lightbox photos={lightbox.photos.map((p) => ({ url: photoSrc(p.url), caption: p.caption || p.registry_no }))} startIndex={lightbox.index} onClose={() => setLightbox(null)} />
      ) : null}
    </div>
  );
}