import { useEffect, useState } from 'react';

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

export default function RepairQueuePage() {
  const [items, setItems] = useState<Item[]>([]);
  const [shown, setShown] = useState(60);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkTarget, setBulkTarget] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/repair-queue');
      const j = await r.json();
      setItems(j.items || []);
      setSelected(new Set());
      setErr('');
    } catch (e: any) { setErr(e.message || 'ошибка'); }
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const removeIds = (ids: number[]) => {
    const gone = new Set(ids);
    setItems(prev => prev.filter(x => !gone.has(x.photo_id)));
    setSelected(prev => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  const moveOne = async (photo_id: number, to_car: string) => {
    await fetch('/api/repair/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ photo_id, to_car }) });
    removeIds([photo_id]);
  };

  const dismissOne = async (photo_id: number) => {
    await fetch('/api/repair/dismiss', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ photo_id }) });
    removeIds([photo_id]);
  };

  const selectedItems = items.filter(i => selected.has(i.photo_id));

  const targetOptions: Candidate[] = [];
  const seen = new Set<string>();
  for (const it of selectedItems) {
    for (const c of it.candidates) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      targetOptions.push(c);
    }
  }
  targetOptions.sort((a,b)=>a.dist-b.dist || a.registry_no.localeCompare(b.registry_no));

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
  };

  const toggle = (id: number, checked: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  };

  const selectVisible = () => setSelected(new Set(items.slice(0, shown).map(i => i.photo_id)));
  const clearSelection = () => setSelected(new Set());

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">Починка реестра</div>
        <h1>Ручная проверка привязки фото</h1>
        <p>Осталось: {items.length}. Здесь фото, где номер на фото не совпал с номером в карточке.</p>
        <p style={{ marginTop: 8, fontSize: 13, color: '#666' }}>
          Если фото уже в правильной карточке — нажмите «Оставить здесь».
          Если подходящей карточки нет — тоже нажмите «Оставить здесь» (фото останется на месте, а из очереди исчезнет).
          Если нужно перенести — нажмите кнопку нужной карточки.
        </p>
      </div>
      {err ? <div className="form-error" style={{ marginTop: 16 }}>{err}</div> : null}
      {loading ? <p style={{ marginTop: 16 }}>Загрузка…</p> : null}

      <div className="card" style={{ marginTop: 16, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong>Выбрано: {selected.size}</strong>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={selectVisible} disabled={items.length === 0}>Выбрать видимые ({Math.min(shown, items.length)})</button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={clearSelection} disabled={selected.size === 0}>Снять выбор</button>
          <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={bulkDismiss} disabled={selected.size === 0 || busy}>
            Оставить выбранные здесь ({selected.size})
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ fontSize: 13 }}>Перенести выбранные в карточку:</label>
          <select value={bulkTarget} onChange={(e) => setBulkTarget(e.target.value)} style={{ maxWidth: 420 }}>
            <option value="">— выберите карточку —</option>
            {targetOptions.map(c => (
              <option key={c.id} value={c.id}>{c.registry_no} · {c.plate || 'без номера'} (расстояние {c.dist})</option>
            ))}
          </select>
          <button className="btn" style={{ fontSize: 12 }} onClick={bulkMoveTo} disabled={selected.size === 0 || !bulkTarget || busy}>
            Перенести выбранные
          </button>
          {busy ? <span style={{ fontSize: 12, color: '#666' }}>Выполняю…</span> : null}
        </div>
        <div style={{ fontSize: 12, color: '#666' }}>
          Подсказка: отметьте несколько фото галочками, затем выберите одну карточку из списка и нажмите «Перенести выбранные».
          В список попадают карточки-кандидаты из отмеченных фото.
        </div>
      </div>

      <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {items.slice(0, shown).map(it => (
          <div key={it.photo_id} className="card" style={{ padding: 12, display: 'grid', gridTemplateColumns: '28px 120px 1fr', gap: 12, alignItems: 'start' }}>
            <input
              type="checkbox"
              checked={selected.has(it.photo_id)}
              onChange={(e) => toggle(it.photo_id, e.target.checked)}
              style={{ width: 18, height: 18, marginTop: 8, cursor: 'pointer' }}
              title="Выбрать фото"
            />
            <a href={it.photo_url} target="_blank" rel="noreferrer">
              <img src={it.photo_url} alt="" style={{ width: 120, height: 90, objectFit: 'cover', background: '#222' }} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
            </a>
            <div>
              <div className="mono" style={{ fontSize: 12 }}>
                фото #{it.photo_id} · <a href={`#/car/${it.car_id}`}>{it.registry_no}</a> · карточка: {it.card_plate || '—'} · OCR: {it.ocr_plate || '—'} · {it.status}
              </div>
              <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {it.candidates.map(c => (
                  <button key={c.id} className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => moveOne(it.photo_id, c.id)} disabled={busy}>
                    → {c.registry_no} {c.plate} (расст. {c.dist})
                  </button>
                ))}
                <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => dismissOne(it.photo_id)} disabled={busy}>
                  Оставить здесь
                </button>
              </div>
              {it.candidates.length === 0 ? (
                <div style={{ marginTop: 6, fontSize: 12, color: '#777' }}>Подходящих карточек не найдено. Можно оставить здесь.</div>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {shown < items.length ? (
        <button className="btn" style={{ marginTop: 16 }} onClick={() => setShown(s => s + 60)}>Показать ещё</button>
      ) : null}
    </div>
  );
}
