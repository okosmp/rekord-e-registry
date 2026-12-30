import { useEffect, useMemo, useRef, useState } from 'react';
import type { Car } from '../types';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';

const ANGLE_LABELS: Record<string, string> = {
  front: 'спереди',
  front34: 'спереди 3/4',
  side: 'сбоку',
  rear34: 'сзади 3/4',
  rear: 'сзади',
  top: 'сверху',
  interior: 'салон',
  engine: 'двигатель / капот',
  detail: 'деталь',
  trunk: 'багажник',
  multi: 'несколько машин на фото',
  unknown: 'неизвестно',
};
const ANGLES = ['front', 'front34', 'side', 'rear34', 'rear', 'top', 'interior', 'engine', 'detail', 'trunk', 'multi', 'unknown'];
const angleLabel = (a: string | null | undefined) => {
  if (!a) return ANGLE_LABELS.unknown;
  return ANGLE_LABELS[a] || a;
};
const TYPE_LABELS: Record<string, string> = {
  exterior: 'снаружи',
  interior: 'салон',
  engine: 'двигатель',
  part: 'запчасть',
  document: 'документ',
  repair: 'ремонт',
  plate: 'номер',
  wheel: 'колесо',
  other: 'прочее',
};
const TYPES = ['exterior', 'interior', 'engine', 'part', 'document', 'repair', 'plate', 'wheel', 'other'];

type Row = { car: Car; photo: Car['photos'][number] };

export default function PhotoAnglesPage({
  cars,
  toast,
  reload,
}: {
  cars: Car[];
  toast?: (msg: string, tone?: 'ok' | 'error') => void;
  reload?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [runStatus, setRunStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [retrainStatus, setRetrainStatus] = useState<{ running: boolean; startedAt: string | null; pid: number | null; log: string } | null>(null);
  const [angleFilter, setAngleFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkAngle, setBulkAngle] = useState('keep');
  const [bulkType, setBulkType] = useState('keep');
  const [onlyWeak, setOnlyWeak] = useState(false);
  const [weakIds, setWeakIds] = useState<Set<number>>(new Set());
  const [weakCount, setWeakCount] = useState(0);
  const [tab, setTab] = useState<'all' | 'manual'>('all');

  useEffect(() => {
    (async () => {
      try {
        const r: any = await (api as any).photoAttrReport();
        const ids = new Set<number>();
        for (const w of r.weak || []) ids.add(Number(w.photoId));
        setWeakIds(ids);
        setWeakCount(r.weakCount || ids.size);
      } catch { /* ignore */ }
    })();
  }, []);

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const car of cars) {
      for (const p of car.photos || []) {
        out.push({ car, photo: p });
      }
    }
    return out;
  }, [cars]);

  const filtered = useMemo(() => {
    return rows.filter(({ car, photo }) => {
      if (tab === 'manual' && photo.attr_source !== 'human') return false;
      if (onlyWeak && !weakIds.has(photo.id)) return false;
      if (angleFilter !== 'all' && (photo.angle || 'unknown') !== angleFilter) return false;
      if (typeFilter !== 'all' && (photo.photo_type || 'photo') !== typeFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        if (!`${car.registry_no}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [rows, angleFilter, typeFilter, search, onlyWeak, weakIds, tab]);

  const counts = useMemo(() => {
    const byAngle: Record<string, number> = {};
    const byType: Record<string, number> = {};
    for (const r of rows) {
      const a = r.photo.angle || 'unknown';
      const t = r.photo.photo_type || 'photo';
      byAngle[a] = (byAngle[a] || 0) + 1;
      byType[t] = (byType[t] || 0) + 1;
    }
    return { byAngle, byType };
  }, [rows]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const s = await api.photoAttrStatus();
        if (alive) setRunStatus(s);
      } catch { /* ignore */ }
      try {
        const s = await api.photoAttrRetrainStatus();
        if (alive) setRetrainStatus(s);
      } catch { /* ignore */ }
    };
    poll();
    const t = setInterval(poll, 2000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const running = !!runStatus?.running || !!retrainStatus?.running;

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of filtered) next.add(r.photo.id);
      return next;
    });
  };

  const clearSelection = () => setSelected(new Set());

  const saveAttr = async (photoId: number, patch: { angle?: string | null; photo_type?: string | null }) => {
    setBusy(true);
    try {
      await api.updatePhotoAttr(photoId, patch);
      toast?.('Сохранено');
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const applyBulk = async () => {
    if (!selected.size) return;
    if (bulkAngle === 'keep' && bulkType === 'keep') {
      toast?.('Выберите что применить', 'error');
      return;
    }
    setBusy(true);
    let okCount = 0;
    try {
      for (const id of selected) {
        const patch: { angle?: string; photo_type?: string } = {};
        if (bulkAngle !== 'keep') patch.angle = bulkAngle;
        if (bulkType !== 'keep') patch.photo_type = bulkType;
        try {
          await api.updatePhotoAttr(id, patch);
          okCount += 1;
        } catch { /* continue */ }
      }
      toast?.(`Применено к ${okCount} фото`);
      clearSelection();
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const markJunk = async (ids: number[]) => {
    if (!ids.length) return;
    setBusy(true);
    try {
      await api.disputePhotos(ids, 'Мусорное фото (страница ракурсов)');
      const r = await api.deleteDisputed(ids);
      toast?.(`Скрыто как мусор: ${r.hidden ?? r.deleted ?? ids.length}`);
      clearSelection();
      reload?.();
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    setBusy(true);
    try {
      await api.photoAttrRun();
      toast?.('Распознавание ракурсов запущено');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const retrain = async () => {
    setBusy(true);
    try {
      await api.photoAttrRetrain();
      toast?.('Переобучение модели запущено');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    } finally {
      setBusy(false);
    }
  };

  const activeLog = retrainStatus?.running ? retrainStatus.log : (runStatus?.log || '');

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Ракурсы и типы фото</div>
        <h1>Проверка ракурсов и типов фото</h1>
        <p>
          Все фото машин с распознанными ракурсом и типом. Можно вручную поправить
          ошибки; исправления не перезаписываются повторным распознаванием.
          Выделите несколько фото для массового изменения.
        </p>
      </div>

      <div className="button-row" style={{ marginBottom: 12, gap: 8 }}>
        <button className={`btn btn--sm ${tab === 'all' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setTab('all')}>Все фото</button>
        <button className={`btn btn--sm ${tab === 'manual' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setTab('manual')}>Ручные метки ({rows.filter(r => r.photo.attr_source === 'human').length})</button>
      </div>

      <div className="statstrip" style={{ marginBottom: 16 }}>
        <div className="stat">
          <div className="stat-value">{rows.length}</div>
          <div className="stat-label">всего фото</div>
        </div>
        <div className="stat">
          <div className="stat-value">{filtered.length}</div>
          <div className="stat-label">в фильтре</div>
        </div>
        <div className="stat">
          <div className="stat-value">{selected.size}</div>
          <div className="stat-label">выделено</div>
        </div>
      </div>

      <div className="button-row" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <button className="btn btn--sm btn--ghost" onClick={retrain} disabled={busy || running}>
          Переобучить модель
        </button>
        <button className="btn btn--sm btn--primary" onClick={run} disabled={busy || running}>
          {running ? 'Распознавание идёт…' : 'Перезапустить распознавание'}
        </button>
        <button
          className={`btn btn--sm ${onlyWeak ? 'btn--primary' : 'btn--ghost'}`}
          onClick={() => setOnlyWeak((v) => !v)}
          disabled={busy}
        >
          Только неуверенные ({weakCount})
        </button>
        <button className="btn btn--sm btn--ghost" onClick={selectAllFiltered} disabled={busy}>
          Выделить все в фильтре
        </button>
        <button className="btn btn--sm btn--ghost" onClick={clearSelection} disabled={busy || !selected.size}>
          Снять выделение
        </button>
      </div>

      {selected.size > 0 ? (
        <div className="button-row" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8, padding: 8, border: '1px solid #ddd', borderRadius: 8 }}>
          <span style={{ fontSize: 12, alignSelf: 'center' }}>Массово применить к {selected.size}:</span>
          <select value={bulkAngle} onChange={(e) => setBulkAngle(e.target.value)} className="input" style={{ width: 140, fontSize: 11 }}>
            <option value="keep">ракурс без изменений</option>
            {ANGLES.map((a) => <option key={a} value={a}>{angleLabel(a)}</option>)}
          </select>
          <select value={bulkType} onChange={(e) => setBulkType(e.target.value)} className="input" style={{ width: 140, fontSize: 11 }}>
            <option value="keep">тип без изменений</option>
            {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t] || t}</option>)}
          </select>
          <button className="btn btn--sm btn--primary" onClick={applyBulk} disabled={busy}>
            Применить
          </button>
          <button className="btn btn--sm btn--danger" onClick={() => markJunk([...selected])} disabled={busy}>
            Скрыть выбранное как мусор
          </button>
        </div>
      ) : null}

      <div className="button-row" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <select value={angleFilter} onChange={(e) => setAngleFilter(e.target.value)} className="input" style={{ width: 160 }}>
          <option value="all">Все ракурсы</option>
          {ANGLES.map((a) => (
            <option key={a} value={a}>{angleLabel(a)} ({counts.byAngle[a] || 0})</option>
          ))}
        </select>
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="input" style={{ width: 160 }}>
          <option value="all">Все типы</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>{TYPE_LABELS[t] || t} ({counts.byType[t] || 0})</option>
          ))}
        </select>
        <input
          className="input"
          placeholder="Поиск по машине"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 200 }}
        />
      </div>

      {activeLog ? (
        <pre style={{ fontSize: 11, maxHeight: 120, overflow: 'auto', background: '#f6f6f6', padding: 8, marginBottom: 12 }}>
          {activeLog}
        </pre>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
        {filtered.slice(0, 200).map(({ car, photo }) => (
          <div key={photo.id} style={{ border: '1px solid #ddd', borderRadius: 8, padding: 8, position: 'relative' }}>
            <label style={{ position: 'absolute', top: 10, left: 10, background: 'rgba(255,255,255,0.9)', padding: 2, borderRadius: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={selected.has(photo.id)}
                onChange={() => toggleSelect(photo.id)}
                disabled={busy}
              />
            </label>
            <img src={photoSrc(photo.url)} alt="" style={{ width: '100%', height: 140, objectFit: 'cover', borderRadius: 4 }} />
            <div style={{ fontSize: 12, marginTop: 6 }}>
              <div>{car.registry_no} · {car.plate || '—'}</div>
              <div className="muted">{angleLabel(photo.angle)} · {TYPE_LABELS[photo.photo_type || 'other'] || photo.photo_type || '—'}{typeof photo.angle_conf === 'number' ? ` · ${Math.round(photo.angle_conf * 100)}%` : ''}</div>
            </div>
            <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
              <select
                className="input"
                value={photo.angle || 'unknown'}
                onChange={(e) => saveAttr(photo.id, { angle: e.target.value })}
                disabled={busy}
                style={{ flex: 1, fontSize: 11 }}
              >
                {ANGLES.map((a) => <option key={a} value={a}>{angleLabel(a)}</option>)}
              </select>
              <select
                className="input"
                value={photo.photo_type || 'photo'}
                onChange={(e) => saveAttr(photo.id, { photo_type: e.target.value })}
                disabled={busy}
                style={{ flex: 1, fontSize: 11 }}
              >
                {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t] || t}</option>)}
              </select>
              <button
                className="btn btn--sm btn--danger"
                onClick={() => markJunk([photo.id])}
                disabled={busy}
                style={{ fontSize: 11 }}
                title="Пометить как мусор и удалить"
              >
                Мусор
              </button>
            </div>
          </div>
        ))}
      </div>
      {filtered.length > 200 ? (
        <p className="muted" style={{ marginTop: 12 }}>Показаны первые 200 из {filtered.length}.</p>
      ) : null}
    </div>
  );
}