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
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [manualTarget, setManualTarget] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [lightbox, setLightbox] = useState<{ photos: PhotoItem[]; index: number } | null>(null);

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

  const verifyOne = async (photoId: number) => {
    await post('/api/photo-review/verify', { photo_id: photoId });
  };
  const hideDuplicate = async (photoId: number, originalId?: number) => {
    const reason = window.prompt('Причина скрытия дубля (оригинал #' + (originalId || '?') + '):', `duplicate of photo #${originalId || ''}`) || '';
    if (!reason.trim()) return;
    await post('/api/photo-review/hide-duplicate', { photo_id: photoId, original_photo_id: originalId, reason });
  };
  const moveOne = async (photoId: number, toCar: string, fromLabel: string, toLabel: string) => {
    if (!window.confirm(`Перенести фото #${photoId}?\n${fromLabel} → ${toLabel}`)) return;
    await post('/api/repair/move', { photo_id: photoId, to_car: toCar });
  };
  const recordDecision = async (photoId: number, action: string, note?: string) => {
    await post('/api/photo-review/decision', { photo_id: photoId, action, note });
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

  const restoreHiddenOne = async (photoId: number) => {
    if (!window.confirm(`Восстановить фото #${photoId} из скрытых?`)) return;
    setBusy(true);
    try {
      await post('/api/photo-review/restore-hidden', { photo_id: photoId });
      toast?.('Фото восстановлено');
      await load();
      reload?.();
    } catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
    setBusy(false);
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

  const openGroups = crossGroups.filter((g) => g.status === 'open');
  const closedGroups = crossGroups.filter((g) => g.status === 'closed');

  const showCross = filter === 'all' || filter === 'cross' || filter === 'checked';
  const showOcr = filter === 'all' || filter === 'ocr' || filter === 'checked';
  const showDisputed = filter === 'all' || filter === 'disputed' || filter === 'checked';
  const showHidden = filter === 'all' || filter === 'hidden' || filter === 'checked';

  const filteredCross = showCross
    ? (filter === 'checked' ? closedGroups : openGroups)
    : [];
  const filteredOcr = showOcr
    ? (filter === 'checked' ? ocrItems.filter((x) => x.reviewed) : ocrItems.filter((x) => !x.reviewed && !x.hidden))
    : [];
  const filteredDisputed = showDisputed
    ? (filter === 'checked' ? disputedItems.filter((x) => x.reviewed) : disputedItems.filter((x) => !x.reviewed))
    : [];
  const filteredHidden = showHidden
    ? (filter === 'checked' ? hiddenItems.filter((x) => x.reviewed) : hiddenItems.filter((x) => !x.reviewed))
    : [];

  const summary = data?.summary || {};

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

  const renderMeta = (p: PhotoItem) => (
    <div style={{ fontSize: 12, color: '#444', lineHeight: 1.5, marginTop: 6 }}>
      <div><strong>Фото #{p.id}</strong> · карточка <a href={`#/car/${p.car_id}`}>{p.registry_no}</a></div>
      <div>Номер авто в карточке: {p.plate || '—'}</div>
      {p.ocr_plate ? <div>Распознанный номер: {p.ocr_plate}</div> : <div>Распознанный номер: —</div>}
      <div>Серия/кузов/цвет: {p.series || '—'} · {p.body || '—'} · {p.color || '—'}</div>
      <div>Год: {p.year || '—'}</div>
      <div>Источник: {p.source || '—'} · source_id: {p.source_id || '—'}</div>
      {p.source_url ? <div>URL публикации: <a href={p.source_url} target="_blank" rel="noreferrer">{p.source_url}</a></div> : null}
      <div>Подпись: {p.caption || '—'}</div>
      <div>Имя файла: {p.url ? p.url.split('/').pop() : '—'}</div>
      {p.hidden ? <div style={{ color: '#a00' }}>Скрыто: {p.hidden_reason || '—'}</div> : null}
      {p.disputed ? <div style={{ color: '#a00' }}>Спорное: {p.disputed_reason || '—'}</div> : null}
      {p.reviewed ? <div style={{ color: '#070' }}>Проверено</div> : null}
    </div>
  );

  const renderActions = (p: PhotoItem, groupPhotos?: PhotoItem[]) => (
    <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
        setBusy(true);
        try { await verifyOne(p.id); toast?.('Привязка подтверждена'); await load(); reload?.(); }
        catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
        setBusy(false);
      }}>Привязка верная</button>

      {p.hidden ? (
        <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
          setBusy(true);
          try { await restoreHiddenOne(p.id); }
          catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
          setBusy(false);
        }}>Восстановить из скрытых</button>
      ) : null}

      {groupPhotos ? groupPhotos.filter((x) => x.id !== p.id).map((orig) => (
        <button key={orig.id} className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
          setBusy(true);
          try { await hideDuplicate(p.id, orig.id); toast?.('Дубль скрыт'); await load(); reload?.(); }
          catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
          setBusy(false);
        }}>Дубль оригинала #{orig.id}</button>
      )) : (
        <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
          setBusy(true);
          try { await hideDuplicate(p.id); toast?.('Дубль скрыт'); await load(); reload?.(); }
          catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
          setBusy(false);
        }}>Подтверждённый дубль</button>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
        <input
          list="car-registry-list"
          placeholder="Реестровый номер или номер авто"
          value={manualTarget[p.id] || ''}
          onChange={(e) => setManualTarget((prev) => ({ ...prev, [p.id]: e.target.value }))}
          style={{ maxWidth: 220, fontSize: 12 }}
          disabled={busy || p.hidden || p.disputed}
        />
        <button className="btn" style={{ fontSize: 12 }} disabled={busy || p.hidden || p.disputed || !(manualTarget[p.id] || '').trim()} onClick={async () => {
          const car = resolveCar(manualTarget[p.id] || '');
          if (!car) { toast?.('Карточка не найдена', 'error'); return; }
          setBusy(true);
          try {
            await moveOne(p.id, car.id, `${p.registry_no} · ${p.plate || '—'}`, `${car.registry_no} · ${car.plate || '—'}`);
            toast?.('Фото перенесено');
            await load();
            reload?.();
          } catch (e: any) { toast?.(e.message || 'Ошибка переноса', 'error'); }
          setBusy(false);
        }}>Перенести</button>
      </div>

      <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
        setBusy(true);
        try { await recordDecision(p.id, 'unresolved', 'Оставлено нерешённым'); toast?.('Оставлено нерешённым'); await load(); }
        catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
        setBusy(false);
      }}>Оставить нерешённым</button>

      <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
        setBusy(true);
        try { await recordDecision(p.id, 'possible_junk', 'Возможный мусор'); toast?.('Отмечено как возможный мусор'); await load(); reload?.(); }
        catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
        setBusy(false);
      }}>Возможный мусор</button>

      <button className="btn btn-ghost" style={{ fontSize: 12 }} disabled={busy} onClick={async () => {
        setBusy(true);
        try { await recordDecision(p.id, 'confirmed_wrong_unknown', 'Ошибка подтверждена, цель неизвестна'); toast?.('Сохранено как нерешённая проблема'); await load(); }
        catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
        setBusy(false);
      }}>Ошибка подтверждена, цель неизвестна</button>
    </div>
  );

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">Проверка фотографий</div>
        <h1>Проверка фотографий</h1>
        <p>Единая страница визуальной проверки привязки фотографий к карточкам автомобилей.</p>
      </div>

      {err ? <div className="form-error" style={{ marginTop: 16 }}>{err}</div> : null}
      {loading ? <p style={{ marginTop: 16 }}>Загрузка…</p> : null}

      <datalist id="car-registry-list">
        {cars.map((c) => <option key={c.id} value={c.registry_no} label={c.plate || ''} />)}
      </datalist>

      <div style={{ marginTop: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12 }}>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>УНИКАЛЬНЫХ ФОТО В ОЧЕРЕДИ</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.uniquePhotosInQueue ?? summary.totalInQueue ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>ОТКРЫТЫХ ГРУПП</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.problemGroups ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>ВСЕГО ГРУПП</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.totalGroups ?? summary.groups ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>ПОДТВЕРЖДЁННЫХ ОШИБОК</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.confirmedWrong ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>НЕРАЗРЕШЁННЫХ</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.unresolved ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <div className="mono muted" style={{ fontSize: 11 }}>ПРОВЕРЕНО</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{summary.checked ?? 0}</div>
        </div>
      </div>

      {summary.statusCounts ? (
        <div className="card" style={{ marginTop: 16, padding: 12, fontSize: 12, color: '#444' }}>
          Решения по статусам:{' '}
          {Object.entries(summary.statusCounts).map(([k, v]) => `${k}: ${v}`).join(' · ')}
          {summary.loaded ? ` · загружено групп/фото: ${summary.loaded.crossGroups}/${summary.loaded.crossPhotos}, OCR ${summary.loaded.ocr}, спорных ${summary.loaded.disputed}, скрытых ${summary.loaded.hidden}` : ''}
        </div>
      ) : null}

      <div className="card" style={{ marginTop: 16, padding: 12, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <strong>Фильтр:</strong>
        {[
          { key: 'all', label: 'Все проблемы' },
          { key: 'cross', label: 'Межкарточные pHash' },
          { key: 'ocr', label: 'Несовпадения OCR' },
          { key: 'disputed', label: 'Спорные фото' },
          { key: 'hidden', label: 'Скрытые на проверку' },
          { key: 'checked', label: 'Уже проверенные' },
        ].map((f) => (
          <button key={f.key} className={`btn btn--sm ${filter === f.key ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={bulkVerify} disabled={selected.size === 0 || busy}>
            Подтвердить выбранные ({selected.size})
          </button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={undoLast} disabled={busy}>Отменить последнее</button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={load} disabled={busy}>Обновить</button>
        </div>
      </div>

      <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
        {filteredCross.map((g) => (
          <div key={g.id} className="card" style={{ padding: 12 }}>
            <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>
              Группа #{g.id} · pHash {g.phash} · {g.status === 'open' ? 'открыта' : 'закрыта'}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 12 }}>
              {g.photos.map((p, idx) => (
                <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, borderRadius: 4 }}>
                  <input
                    type="checkbox"
                    checked={selected.has(p.id)}
                    onChange={(e) => toggle(p.id, e.target.checked)}
                    style={{ marginBottom: 6 }}
                  />
                  <img
                    src={photoSrc(p.url)}
                    alt=""
                    style={{ width: '100%', height: 180, objectFit: 'cover', background: '#222', cursor: 'pointer' }}
                    onClick={() => setLightbox({ photos: g.photos, index: idx })}
                  />
                  {renderMeta(p)}
                  {renderActions(p, g.photos)}
                </div>
              ))}
            </div>
          </div>
        ))}

        {filteredOcr.length > 0 ? (
          <div className="card" style={{ padding: 12 }}>
            <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>Несовпадения OCR и номера карточки (загружено {ocrItems.length} из {summary?.totals?.ocr ?? ocrItems.length})</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {filteredOcr.map((p) => (
                <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, borderRadius: 4, display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
                  <img src={photoSrc(p.url)} alt="" style={{ width: 120, height: 90, objectFit: 'cover', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: [p], index: 0 })} />
                  <div>
                    {renderMeta(p)}
                   {p.candidates && p.candidates.length > 0 ? (
                      <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ fontSize: 12, color: '#555' }}>Кандидаты для переноса (сравните фото):</div>
                        {p.candidates.map((c) => {
                          const candCar = carById.get(String(c.id));
                          const candPhoto = candCar?.photos?.[0]?.url;
                          return (
                            <div key={c.id} style={{ display: 'grid', gridTemplateColumns: '84px 1fr', gap: 8, border: '1px solid var(--line)', padding: 6, borderRadius: 4 }}>
                              <img src={photoSrc(candPhoto || '')} alt="" style={{ width: 84, height: 63, objectFit: 'cover', background: '#222' }} />
                              <div>
                                <div style={{ fontSize: 12 }}><strong>{c.registry_no}</strong> · {c.plate || '—'} · расстояние {c.dist}</div>
                                {candCar ? <div style={{ fontSize: 11, color: '#666' }}>{candCar.year} · {candCar.series} · {candCar.body} · {candCar.color_name || candCar.color_simple || '—'}</div> : null}
                                <button className="btn btn-ghost" style={{ fontSize: 12, marginTop: 4 }} disabled={busy || p.hidden || p.disputed} onClick={async () => {
                                  if (!window.confirm(`Перенести фото #${p.id}?\n${p.registry_no} · ${p.plate || '—'} → ${c.registry_no} · ${c.plate || '—'}`)) return;
                                  setBusy(true);
                                  try {
                                    await moveOne(p.id, c.id, `${p.registry_no} · ${p.plate || '—'}`, `${c.registry_no} · ${c.plate || '—'}`);
                                    toast?.('Фото перенесено');
                                    await load();
                                    reload?.();
                                  } catch (e: any) { toast?.(e.message || 'Ошибка', 'error'); }
                                  setBusy(false);
                                }}>Перенести в эту карточку</button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                    {renderActions(p)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {filteredDisputed.length > 0 ? (
          <div className="card" style={{ padding: 12 }}>
            <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>Спорные фотографии (загружено {disputedItems.length} из {summary?.totals?.disputed ?? disputedItems.length})</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {filteredDisputed.map((p) => (
                <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
                  <img src={photoSrc(p.url)} alt="" style={{ width: 120, height: 90, objectFit: 'cover', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: [p], index: 0 })} />
                  <div>
                    {renderMeta(p)}
                    {renderActions(p)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {filteredHidden.length > 0 ? (
          <div className="card" style={{ padding: 12 }}>
            <div className="mono" style={{ fontSize: 12, marginBottom: 8 }}>Скрытые фотографии, требующие проверки (загружено {hiddenItems.length} из {summary?.totals?.hidden ?? hiddenItems.length})</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {filteredHidden.map((p) => (
                <div key={p.id} style={{ border: '1px solid var(--line)', padding: 8, display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12 }}>
                  <img src={photoSrc(p.url)} alt="" style={{ width: 120, height: 90, objectFit: 'cover', background: '#222', cursor: 'pointer' }} onClick={() => setLightbox({ photos: [p], index: 0 })} />
                  <div>
                    {renderMeta(p)}
                    <div style={{ fontSize: 12, color: '#666', marginTop: 6 }}>Скрытые фото не переносятся до восстановления.</div>
                    {renderActions(p)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {!loading && filteredCross.length === 0 && filteredOcr.length === 0 && filteredDisputed.length === 0 && filteredHidden.length === 0 ? (
          <div className="empty-state" style={{ marginTop: 20 }}>
            <h3>Нет фотографий для проверки</h3>
            <p>В выбранном фильтре фотографий не найдено.</p>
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
        <Lightbox
          photos={lightbox.photos.map((p) => ({ url: photoSrc(p.url), caption: p.caption || p.registry_no }))}
          startIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}