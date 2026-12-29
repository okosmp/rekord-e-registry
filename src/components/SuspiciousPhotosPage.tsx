import { useEffect, useMemo, useState } from 'react';
import type { Car } from '../types';
import { photoSrc } from '../lib/photoUrl';

type Candidate = { id: string; registry_no: string; plate: string; dist: number };
type Item = {
  photo_id: number;
  car_id: string;
  registry_no: string;
  card_plate: string | null;
  ocr_plate: string | null;
  ocr_plate_canon: string | null;
  status: string;
  photo_url: string;
  source_url: string | null;
  candidates: Candidate[];
  compare_verdict?: string;
  compare_detail?: string;
  dump_plate?: string | null;
  minSameTrusted?: number | null;
};

const ANGLE_LABELS: Record<string, string> = {
  front: 'спереди', front34: 'спереди 3/4', side: 'сбоку', rear34: 'сзади 3/4',
  rear: 'сзади', top: 'сверху', interior: 'салон', engine: 'двигатель', detail: 'деталь',
  trunk: 'багажник', multi: 'несколько машин', unknown: 'неизвестно',
};
const TYPE_LABELS: Record<string, string> = {
  exterior: 'снаружи', interior: 'салон', engine: 'двигатель', part: 'запчасть',
  document: 'документ', repair: 'ремонт', plate: 'номер', wheel: 'колесо', other: 'прочее',
};

function normPlate(v: string | null | undefined): string {
  return String(v || '').toUpperCase().replace(/\s+/g, '').replace(/[A-Z]/g, (ch) => ({
    A: 'А', B: 'В', E: 'Е', K: 'К', M: 'М', H: 'Н', O: 'О', P: 'Р', C: 'С', T: 'Т', Y: 'У', X: 'Х',
  }[ch] || ch));
}

export default function SuspiciousPhotosPage({
  cars,
  toast,
  reload,
}: {
  cars: Car[];
  toast?: (msg: string, tone?: 'ok' | 'error') => void;
  reload?: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [disputedMismatch, setDisputedMismatch] = useState<any[]>([]);
  const [tab, setTab] = useState<'queue' | 'disputed'>('queue');
  const [shown, setShown] = useState(40);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [manualTarget, setManualTarget] = useState<Record<number, string>>({});
  const [bulkTarget, setBulkTarget] = useState('');
  const [angleFilter, setAngleFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortMode, setSortMode] = useState('suspicion');
  const [search, setSearch] = useState('');

  const carById = useMemo(() => new Map(cars.map((c) => [c.id, c])), [cars]);
  const carByRegistry = useMemo(() => new Map(cars.map((c) => [c.registry_no, c])), [cars]);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/suspicious-photos');
      const j = await r.json();
      setItems(j.items || []);
      setDisputedMismatch(j.disputedMismatch || []);
      setSelected(new Set());
      setErr('');
    } catch (e: any) { setErr(e.message || 'ошибка'); }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const removeIds = (ids: number[]) => {
    const gone = new Set(ids);
    setItems((prev) => prev.filter((x) => !gone.has(x.photo_id)));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  const resolveCar = (value: string): Car | null => {
    const v = value.trim();
    if (!v) return null;
    const byReg = carByRegistry.get(v);
    if (byReg) return byReg;
    const q = normPlate(v);
    return cars.find((c) => normPlate(c.plate) === q && q.length > 3) || null;
  };

  const moveOne = async (photo_id: number, to_car: string) => {
    await fetch('/api/repair/move', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photo_id, to_car }),
    });
    removeIds([photo_id]);
    toast?.('Фото перенесено');
    reload?.();
  };

  const dismissOne = async (photo_id: number) => {
    await fetch('/api/repair/dismiss', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photo_id }),
    });
    removeIds([photo_id]);
  };

  const moveManual = async (photo_id: number) => {
    const value = manualTarget[photo_id] || '';
    const car = resolveCar(value);
    if (!car) { toast?.('Карточка не найдена. Введите реестровый номер или номерной знак.', 'error'); return; }
    setBusy(true);
    try {
      await moveOne(photo_id, car.id);
    } catch (e: any) {
      toast?.(e.message || 'Ошибка переноса', 'error');
    } finally {
      setBusy(false);
    }
  };

  const bulkDismiss = async () => {
    if (selected.size === 0) return;
    setBusy(true);
    const ids = Array.from(selected);
    for (const id of ids) {
      await fetch('/api/repair/dismiss', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ photo_id: id }) });
    }
    removeIds(ids);
    setBusy(false);
  };

  const bulkMoveTo = async () => {
    if (selected.size === 0 || !bulkTarget) return;
    setBusy(true);
    const ids = Array.from(selected);
    for (const photo_id of ids) {
      await fetch('/api/repair/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ photo_id, to_car: bulkTarget }) });
    }
    removeIds(ids);
    setBusy(false);
    toast?.('Выбранные фото перенесены');
    reload?.();
  };

  const toggle = (id: number, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  };

  const filtered = useMemo(() => {
    return items.filter((it) => {
      const car = carById.get(it.car_id);
      const photo = car?.photos?.find((p) => p.id === it.photo_id);
      if (angleFilter !== 'all' && (photo?.angle || 'unknown') !== angleFilter) return false;
      if (typeFilter !== 'all' && (photo?.photo_type || 'other') !== typeFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        const hay = [it.registry_no, it.card_plate, it.ocr_plate, car?.color_name, car?.body, car?.series].map((v) => String(v || '').toLowerCase()).join(' ');
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, carById, angleFilter, typeFilter, search]);

  const sorted = useMemo(() => {
    const statusRank: Record<string, number> = { mismatch: 0, 'partial-match': 1, 'match-permutation': 2, 'no-plate-read': 3 };
    const minOtherDist = (it: Item) => {
      const others = (it.candidates || []).filter((c) => c.id !== it.car_id);
      if (others.length === 0) return 99;
      return Math.min(...others.map((c) => c.dist));
    };
    const arr = [...filtered];
    arr.sort((a, b) => {
      if (sortMode === 'photo-desc') return b.photo_id - a.photo_id;
      if (sortMode === 'registry') return String(a.registry_no).localeCompare(String(b.registry_no));
      if (sortMode === 'candidate') return minOtherDist(a) - minOtherDist(b);
      if (sortMode === 'status') return (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
      // suspicion (default): status, then closest other candidate, then OCR distance proxy
      const sa = statusRank[a.status] ?? 9;
      const sb = statusRank[b.status] ?? 9;
      if (sa !== sb) return sa - sb;
      const da = minOtherDist(a);
      const db = minOtherDist(b);
      if (da !== db) return da - db;
      return b.photo_id - a.photo_id;
    });
    return arr;
  }, [filtered, sortMode]);

  const targetOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: Candidate[] = [];
    for (const it of items.filter((i) => selected.has(i.photo_id))) {
      for (const c of it.candidates) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
      }
    }
    out.sort((a, b) => a.dist - b.dist || a.registry_no.localeCompare(b.registry_no));
    return out;
  }, [items, selected]);

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">Починка реестра</div>
        <h1>Подозрительные фотографии</h1>
        <p>
          Фото, где номер на снимке не совпал с номером в карточке, либо снимок вызывает сомнение.
          Здесь показано, где фото лежит сейчас, и предложены карточки, куда его можно перенести.
        </p>
        <p style={{ marginTop: 8, fontSize: 13, color: '#666' }}>
          Если фото уже в правильной карточке — нажмите «Оставить здесь».
          Если нужной карточки нет в списке — введите её реестровый номер (или номерной знак) в поле и нажмите «Перенести».
        </p>
      </div>

      {err ? <div className="form-error" style={{ marginTop: 16 }}>{err}</div> : null}
      {loading ? <p style={{ marginTop: 16 }}>Загрузка…</p> : null}

      <div className="button-row" style={{ marginBottom: 12, gap: 8 }}>
        <button className={`btn btn--sm ${tab === 'queue' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setTab('queue')}>По номеру ({items.length})</button>
        <button className={`btn btn--sm ${tab === 'disputed' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setTab('disputed')}>Спорные по несовпадению ({disputedMismatch.length})</button>
      </div>

      <datalist id="car-registry-list">
        {cars.map((c) => (
          <option key={c.id} value={c.registry_no} label={c.plate || ''} />
        ))}
      </datalist>

      <div className="card" style={{ marginTop: 16, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong>Выбрано: {selected.size}</strong>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => setSelected(new Set(sorted.slice(0, shown).map((i) => i.photo_id)))} disabled={filtered.length === 0}>
            Выбрать видимые ({Math.min(shown, filtered.length)})
          </button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => setSelected(new Set())} disabled={selected.size === 0}>Снять выбор</button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={bulkDismiss} disabled={selected.size === 0 || busy}>
            Оставить выбранные здесь ({selected.size})
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ fontSize: 13 }}>Перенести выбранные в карточку:</label>
          <select value={bulkTarget} onChange={(e) => setBulkTarget(e.target.value)} style={{ maxWidth: 420 }}>
            <option value="">— выберите карточку —</option>
            {targetOptions.map((c) => (
              <option key={c.id} value={c.id}>{c.registry_no} · {c.plate || 'без номера'} (расстояние {c.dist})</option>
            ))}
          </select>
          <button className="btn" style={{ fontSize: 12 }} onClick={bulkMoveTo} disabled={selected.size === 0 || !bulkTarget || busy}>
            Перенести выбранные
          </button>
          {busy ? <span style={{ fontSize: 12, color: '#666' }}>Выполняю…</span> : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <input placeholder="Поиск по реестру, номеру, цвету…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 260, fontSize: 12 }} />
          <select value={angleFilter} onChange={(e) => setAngleFilter(e.target.value)} style={{ fontSize: 12 }}>
            <option value="all">Все ракурсы</option>
            {Object.entries(ANGLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} style={{ fontSize: 12 }}>
            <option value="all">Все типы</option>
            {Object.entries(TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={sortMode} onChange={(e) => setSortMode(e.target.value)} style={{ fontSize: 12 }}>
            <option value="suspicion">Сначала самые подозрительные</option>
            <option value="status">По статусу (несовпадение → частичное → ...)</option>
            <option value="candidate">По ближайшему кандидату</option>
            <option value="photo-desc">По номеру фото (убыв.)</option>
            <option value="registry">По реестровому номеру</option>
          </select>
        </div>
      </div>

      {tab === 'queue' ? (
      <>
      <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {sorted.slice(0, shown).map((it) => {
          const car = carById.get(it.car_id);
          const photo = car?.photos?.find((p) => p.id === it.photo_id);
          return (
            <div key={it.photo_id} className="card" style={{ padding: 12, display: 'grid', gridTemplateColumns: '28px 120px 1fr', gap: 12, alignItems: 'start' }}>
              <input
                type="checkbox"
                checked={selected.has(it.photo_id)}
                onChange={(e) => toggle(it.photo_id, e.target.checked)}
                style={{ width: 18, height: 18, marginTop: 8, cursor: 'pointer' }}
                title="Выбрать фото"
              />
              <a href={it.photo_url} target="_blank" rel="noreferrer">
                <img src={photoSrc(it.photo_url)} alt="" style={{ width: 120, height: 90, objectFit: 'cover', background: '#222' }} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
              </a>
              <div>
                <div className="mono" style={{ fontSize: 12 }}>
                  фото #{it.photo_id} · <a href={`#/car/${it.car_id}`}>{it.registry_no}</a>
                  {car?.plate ? ` · карточка: ${car.plate}` : ''}
                  {it.card_plate ? ` · карточка (OCR-отчёт): ${it.card_plate}` : ''}
                  · OCR: {it.ocr_plate || '—'} · {it.status}
                </div>
                <div style={{ marginTop: 4, fontSize: 12, color: '#555' }}>
                  Сейчас в карточке: {car?.year || '—'} · {car?.series || '—'} · {car?.body || '—'} · {car?.color_name || car?.color_simple || '—'} · {car?.city || '—'}
                  {photo ? ` · ракурс: ${ANGLE_LABELS[photo.angle || 'unknown'] || photo.angle} · тип: ${TYPE_LABELS[photo.photo_type || 'other'] || photo.photo_type}` : ''}
                </div>
                {it.compare_verdict ? (
                  <div style={{ marginTop: 4, fontSize: 11, color: '#888' }}>
                    Проверка: {it.compare_verdict}{it.compare_detail ? ` — ${it.compare_detail}` : ''}
                  </div>
                ) : null}
                <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {it.candidates.map((c) => {
                    const tc = carById.get(c.id);
                    return (
                      <button key={c.id} className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => moveOne(it.photo_id, c.id)} disabled={busy}>
                        → {c.registry_no} {c.plate || tc?.plate || ''} (расст. {c.dist})
                      </button>
                    );
                  })}
                  <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => dismissOne(it.photo_id)} disabled={busy}>
                    Оставить здесь
                  </button>
                </div>
                {it.candidates.length === 0 ? (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#777' }}>Подходящих карточек не найдено. Можно оставить здесь или ввести номер вручную.</div>
                ) : null}
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <input
                    list="car-registry-list"
                    placeholder="Реестровый номер или номерной знак"
                    value={manualTarget[it.photo_id] || ''}
                    onChange={(e) => setManualTarget((prev) => ({ ...prev, [it.photo_id]: e.target.value }))}
                    style={{ maxWidth: 260, fontSize: 12 }}
                  />
                  <button className="btn" style={{ fontSize: 12 }} onClick={() => moveManual(it.photo_id)} disabled={busy || !(manualTarget[it.photo_id] || '').trim()}>
                    Перенести
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {shown < sorted.length ? (
        <button className="btn" style={{ marginTop: 16 }} onClick={() => setShown((s) => s + 40)}>Показать ещё</button>
      ) : null}

      {!loading && sorted.length === 0 ? (
        <div className="empty-state" style={{ marginTop: 20 }}>
          <h3>Нет подозрительных фото</h3>
          <p>В текущем фильтре фотографий не найдено.</p>
        </div>
      ) : null}
      </>
      ) : (
      <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {disputedMismatch.map((it: any) => (
          <div key={it.photo_id} className="card" style={{ padding: 12, display: 'grid', gridTemplateColumns: '120px 1fr', gap: 12, alignItems: 'start' }}>
            <a href={it.photo_url} target="_blank" rel="noreferrer">
              <img src={photoSrc(it.photo_url)} alt="" style={{ width: 120, height: 90, objectFit: 'cover', background: '#222' }} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
            </a>
            <div>
              <div className="mono" style={{ fontSize: 12 }}>
                фото #{it.photo_id} · {it.registry_no} · {it.disputed_reason || 'спорное'}
              </div>
              <div style={{ marginTop: 4, fontSize: 12, color: '#555' }}>
                Сейчас в карточке: {it.car_series || '—'} · {it.car_body || '—'} · {it.car_color || '—'}
                {it.photo_angle ? ` · ракурс: ${ANGLE_LABELS[it.photo_angle] || it.photo_angle}` : ''}
                {it.photo_type ? ` · тип: ${TYPE_LABELS[it.photo_type] || it.photo_type}` : ''}
              </div>
              <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <input
                  list="car-registry-list"
                  placeholder="Реестровый номер или номерной знак"
                  value={manualTarget[it.photo_id] || ''}
                  onChange={(e) => setManualTarget((prev) => ({ ...prev, [it.photo_id]: e.target.value }))}
                  style={{ maxWidth: 260, fontSize: 12 }}
                />
                <button className="btn" style={{ fontSize: 12 }} onClick={() => moveManual(it.photo_id)} disabled={busy || !(manualTarget[it.photo_id] || '').trim()}>
                  Перенести
                </button>
                <a className="btn btn-ghost" style={{ fontSize: 12 }} href="#/disputed">Открыть спорные фото</a>
              </div>
            </div>
          </div>
        ))}
      </div>
      )}
    </div>
  );
}
