import { useEffect, useState } from 'react';

type Status = {
  scan: { checked: number; total: number; match: number; mismatch: number; noRead: number };
  reassign: { count: number; recent: { photo_id: number; from_car: string; to_car: string; ocr_plate: string; ts: string }[] };
  phash: { count: number; recent: { photo_id: number; car_id: string; target_car: string; ts: string }[] };
  queue: { count: number };
  download: { remaining: number; total: number; done: number };
  counts: { cars: number; photos: number };
};

export default function RepairLogPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const r = await fetch('/api/repair-status');
        const j = await r.json();
        if (!cancelled) { setStatus(j); setErr(''); }
      } catch (e: any) {
        if (!cancelled) setErr(e.message || 'ошибка');
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => { cancelled = true; clearInterval(t); };
  }, []);

  const stages = [
    { date: '2026-12-01', title: 'Сбор реестра', text: 'Первые записи и фото. Ручная проверка.' },
    { date: '2026-12-04', title: 'Первый большой импорт', text: 'PlatesMania, форум, oldcarfoto. Фото привязывались по source_id без проверки номера на фото.' },
    { date: '2026-12-23', title: 'Массовый импорт (причина неразберихи)', text: 'PlatesMania 4140, drive2 1528, oldcarfoto 476, форум 49 фото за день. Фото привязывались по source_id без проверки.' },
    { date: '2026-12-24', title: 'Крах проекта', text: 'Обнаружены перепутанные фото, ложные дубликаты в слиянии, битые превью.' },
    { date: '2026-12-26', title: 'Начало починки', text: 'Исправлены 11 файлов с неверным расширением. Скачаны 396 удалённых фото. Добавлен placeholder для битых фото.' },
    { date: '2026-12-27', title: 'OCR-проверка фото vs карточка', text: 'Сканирование локальных фото (PaddleOCR). Фото, где номер на фото совпадает с другой карточкой, перепривязывается.' },
    { date: '2026-12-27', title: 'Исправление phash-дублей', text: 'Обработано 12 групп: 12 дублирующихся фото удалено. 25 групп пропущено (OCR не совпал) — для ручной проверки.' },
  ];

  return (
    <div className="wrap" style={{ padding: '40px 32px 72px' }}>
      <div className="page-head">
        <div className="eyebrow">Починка реестра</div>
        <h1>Хронология и этапы (живая)</h1>
        <p>Обновляется каждые 5 секунд. Показывает текущий прогресс починки.</p>
      </div>

      {err ? <div className="form-error" style={{ marginTop: 16 }}>{err}</div> : null}

      {status ? (
        <div style={{ marginTop: 24, display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
          <div className="card" style={{ padding: 12 }}>
            <div className="mono muted" style={{ fontSize: 11 }}>СКАН ФОТО</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{status.scan.checked} / {status.scan.total}</div>
            <div className="muted" style={{ fontSize: 12 }}>совпадений {status.scan.match}, несовпадений {status.scan.mismatch}, не прочитано {status.scan.noRead}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="mono muted" style={{ fontSize: 11 }}>ПЕРЕПРИВЯЗАНО ФОТО</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{status.reassign.count}</div>
            <div className="muted" style={{ fontSize: 12 }}>по номеру на фото</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="mono muted" style={{ fontSize: 11 }}>РУЧНАЯ ПРОВЕРКА</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{status.queue.count}</div>
            <div className="muted" style={{ fontSize: 12 }}><a href="#/repair-queue">открыть очередь</a></div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="mono muted" style={{ fontSize: 11 }}>PHASH-ДУБЛИ</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{status.phash.count}</div>
            <div className="muted" style={{ fontSize: 12 }}>удалено из неправильных карточек</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="mono muted" style={{ fontSize: 11 }}>УДАЛЁННЫЕ ФОТО</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{status.download.remaining}</div>
            <div className="muted" style={{ fontSize: 12 }}>осталось скачать (скачано {status.download.done})</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="mono muted" style={{ fontSize: 11 }}>ВСЕГО</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{status.counts.cars} / {status.counts.photos}</div>
            <div className="muted" style={{ fontSize: 12 }}>карточек / фото</div>
          </div>
        </div>
      ) : null}

      <div style={{ paddingTop: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {stages.map((s, i) => (
          <section key={i} style={{ borderTop: '1px solid var(--ink)', paddingTop: 12 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 4 }}>
              <span className="mono muted" style={{ fontSize: 12 }}>{s.date}</span>
              <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase' }}>{s.title}</h2>
            </div>
            <p style={{ fontSize: 14, lineHeight: 1.5 }}>{s.text}</p>
          </section>
        ))}
      </div>

      {status && status.reassign.recent.length > 0 ? (
        <div style={{ paddingTop: 32 }}>
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 22, textTransform: 'uppercase' }}>Последние перепривязки</h2>
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {status.reassign.recent.map((r, i) => (
              <div key={i} className="mono" style={{ fontSize: 12, borderBottom: '1px solid var(--line)', padding: '4px 0' }}>
                фото #{r.photo_id} → карточка{' '}
                <a href={`#/car/${r.to_car}`}>{r.to_car.slice(0, 8)}</a>{' '}
                (номер {r.ocr_plate})
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {status && status.phash.recent.length > 0 ? (
        <div style={{ paddingTop: 32 }}>
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 22, textTransform: 'uppercase' }}>Последние удаления phash-дублей</h2>
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {status.phash.recent.map((r, i) => (
              <div key={i} className="mono" style={{ fontSize: 12, borderBottom: '1px solid var(--line)', padding: '4px 0' }}>
                фото #{r.photo_id} удалено из карточки {r.car_id.slice(0, 8)} → оставлено в {r.target_car.slice(0, 8)}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}