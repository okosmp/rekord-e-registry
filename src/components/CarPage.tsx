import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Car } from '../types';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';
import { go } from '../lib/router';
import {
  BODY_LABELS, FUEL_LABELS, SOURCE_LABELS, SOURCE_SITES, STATUS_LABELS,
  TRANSMISSION_LABELS, actionLabel, fmtDate, fmtDateTime, fmtKm, fmtNumber, fmtPrice,
} from '../lib/format';
import { SeriesChip, StatusChip, Swatch } from './ui';
import Lightbox from './Lightbox';

function Row({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <tr>
      <th>{k}</th>
      <td className={mono ? 'mono' : ''}>{v === null || v === undefined || v === '' ? '—' : v}</td>
    </tr>
  );
}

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

export default function CarPage({
  id,
  cars,
  onEdit,
  onDeleted,
  toast,
}: {
  id: string;
  cars: Car[];
  onEdit: (car: Car) => void;
  onDeleted: () => void;
  toast: (msg: string, tone?: 'ok' | 'error') => void;
}) {
  const [car, setCar] = useState<Car | null>(null);
  const [error, setError] = useState('');
  const [idx, setIdx] = useState(0);
  const [box, setBox] = useState(false);
  const [recognizingColor, setRecognizingColor] = useState(false);

  const fixAttr = async (photoId: number, field: 'angle' | 'photo_type') => {
    const label = field === 'angle' ? 'ракурс (front, front34, side, rear34, rear, top, interior, engine, detail, trunk, multi)' : 'тип (exterior, interior, engine, part, document, repair, plate, wheel)';
    const val = window.prompt(`Новый ${label}:`);
    if (val === null) return;
    try {
      await api.updatePhotoAttr(photoId, { [field]: val.trim() || null });
      const fresh = await api.car(id);
      setCar(fresh.car);
      toast?.('Атрибут обновлён');
    } catch (e: any) {
      toast?.(e.message || 'Ошибка', 'error');
    }
  };
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dupGroups, setDupGroups] = useState<{ reason: string; key: string; cars: Car[] }[]>([]);
  const [dupBusy, setDupBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setCar(null);
    setError('');
    setIdx(0);
    api.car(id)
      .then((r) => { if (alive) setCar(r.car); })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [id]);

  useEffect(() => {
    let alive = true;
    api.carDuplicates(id)
      .then((r) => { if (alive) setDupGroups(r.groups || []); })
      .catch(() => { if (alive) setDupGroups([]); });
    return () => { alive = false; };
  }, [id]);

  useEffect(() => {
    if (!box) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBox(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [box]);

  const order = useMemo(() => [...cars].sort((a, b) => a.year - b.year || a.registry_no.localeCompare(b.registry_no)), [cars]);
  const pos = car ? order.findIndex((c) => c.id === car.id) : -1;
  const prev = pos > 0 ? order[pos - 1] : null;
  const next = pos >= 0 && pos < order.length - 1 ? order[pos + 1] : null;

  if (error) {
    return (
      <div className="wrap detail">
        <div className="empty-state">
          <h3>Запись не найдена</h3>
          <p>{error}</p>
          <a className="btn" href="#/">Вернуться в реестр</a>
        </div>
      </div>
    );
  }

  if (!car) {
    return (
      <div className="wrap detail">
        <div className="empty-state"><p className="mono">загрузка записи…</p></div>
      </div>
    );
  }

  const photos = car.photos;
  const active = photos[Math.min(idx, Math.max(photos.length - 1, 0))];
  const allPhotos = photos.length;

  const step = (delta: number) => {
    if (!allPhotos) return;
    setIdx((prevIdx) => (prevIdx + delta + allPhotos) % allPhotos);
  };

  const remove = async () => {
    if (!window.confirm(`Удалить запись ${car.registry_no} из реестра? Действие попадёт в журнал изменений.`)) return;
    try {
      await api.deleteCar(car.id);
      toast(`Запись ${car.registry_no} удалена`);
      onDeleted();
      go('#/');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const sourceLink = car.source_url || SOURCE_SITES[car.source] || '';
  const sourceLabels = (car.sources && car.sources.length ? car.sources : [car.source])
    .map((s) => SOURCE_LABELS[s] || s);

  const recognizeColor = async () => {
    if (!car) return;
    setRecognizingColor(true);
    try {
      const res = await api.recognizeColor(car.id);
      setCar(res.car);
      toast(`Цвет распознан: ${res.color}`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setRecognizingColor(false);
    }
  };

  const uploadPhotoFile = async (file: File) => {
    if (!car) return;
    setUploadingPhoto(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('не удалось прочитать файл'));
        r.readAsDataURL(file);
      });
      const res = await api.uploadPhoto(car.id, { image: dataUrl, filename: file.name, caption: file.name });
      setCar(res.car);
      toast(`Фото загружено: ${file.name}`);
    } catch (e: any) {
      toast(e.message || 'Загрузка не удалась', 'error');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const reloadDuplicates = async () => {
    try {
      const r = await api.carDuplicates(id);
      setDupGroups(r.groups || []);
    } catch {
      setDupGroups([]);
    }
  };

  const mergeKeepThis = async (otherId: string) => {
    if (!window.confirm('Объединить записи? Вторая запись будет удалена, её фото и данные перенесены в эту.')) return;
    setDupBusy(true);
    try {
      await api.mergeCars(car!.id, otherId);
      toast('Записи объединены');
      const r = await api.car(car!.id);
      setCar(r.car);
      await reloadDuplicates();
      onDeleted();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setDupBusy(false);
    }
  };

  const mergeKeepOther = async (otherId: string) => {
    if (!window.confirm('Объединить записи? Эта запись будет удалена, её фото и данные перенесены в выбранную.')) return;
    setDupBusy(true);
    try {
      await api.mergeCars(otherId, car!.id);
      toast('Записи объединены');
      go(`#/car/${otherId}`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setDupBusy(false);
    }
  };

  const dismissDup = async (otherId: string) => {
    setDupBusy(true);
    try {
      await api.dismissDuplicate(car!.id, otherId);
      toast('Отмечено как разные машины');
      await reloadDuplicates();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setDupBusy(false);
    }
  };

  return (
    <div className="wrap detail">
      <div className="breadcrumb">
        <a href="#/">Реестр</a>
        <span>/</span>
        <span>{car.registry_no}</span>
      </div>

      <div className="detail-head">
        <div>
          <div className="detail-kicker">
            <SeriesChip series={car.series} />
            <StatusChip status={car.status} />
            {car.demo ? <span className="chip chip--demo">демонстрационная запись</span> : null}
          </div>
          <h1 className="detail-title">
            {car.year} <span>Opel Rekord</span> {car.series}
          </h1>
          <div className="detail-sub">
            {car.registry_no} · {BODY_LABELS[car.body] || car.body}
            {car.engine_label ? ` · ${car.engine_label}` : ''}
            {car.color_name ? ` · ${car.color_name}` : ''}
          </div>
        </div>
        <div className="detail-actions">
          <button className="btn btn--ghost" onClick={() => onEdit(car)}>Редактировать</button>
          <button className="btn btn--ghost" onClick={() => fileInputRef.current?.click()} disabled={uploadingPhoto}>
            {uploadingPhoto ? 'Загрузка…' : 'Загрузить фото'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadPhotoFile(f); }}
          />
          <button className="btn btn--danger" onClick={remove}>Удалить</button>
        </div>
      </div>

      <div className="detail-grid">
        <div>
          {allPhotos ? (
            <>
              <div className="gallery-main" onClick={() => setBox(true)}>
                <img src={photoSrc(active.url)} alt={active.caption || car.registry_no} />
                {active.year ? <span className="gallery-tag">{active.year}</span> : null}
                {allPhotos > 1 ? (
                  <div className="gallery-nav" onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => step(-1)} aria-label="Предыдущее фото">‹</button>
                    <button onClick={() => step(1)} aria-label="Следующее фото">›</button>
                  </div>
                ) : null}
              </div>
              <div className="gallery-caption">
                <span>{active.caption || 'без подписи'}</span>
                <span>
                  {idx + 1} / {allPhotos}
                  {active.kind === 'illustration' ? ' · иллюстрация' : ''}
                </span>
              </div>
              <div className="gallery-thumbs">
                {photos.map((p, i) => (
                  <button
                    key={p.id}
                    className={`gallery-thumb ${i === idx ? 'active' : ''}`}
                    onClick={() => setIdx(i)}
                    title={p.caption || ''}
                  >
                    <img src={photoSrc(p.url)} alt={p.caption || `фото ${i + 1}`} loading="lazy" />
                    {p.year ? <span className="thumb-year">{p.year}</span> : null}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="gallery-empty">
              Фотографий пока нет.
              <br />
              Добавьте снимки разных лет через «Редактировать».
            </div>
          )}

          <div className="detail-section">
            <div className="section-head">
              <h2>Описание</h2>
            </div>
            <p className="notes-text">{car.notes || 'Примечания к этой машине пока не заполнены.'}</p>
            {car.features.length ? (
              <div className="feature-list">
                {car.features.map((f) => <span className="chip" key={f}>{f}</span>)}
              </div>
            ) : null}
          </div>

          {dupGroups.length ? (
            <div className="detail-section">
              <div className="section-head">
                <h2>Возможные дубликаты</h2>
                <span className="count">{dupGroups.reduce((n, g) => n + g.cars.filter((c) => c.id !== car.id).length, 0)}</span>
              </div>
              {dupGroups.map((g, gi) => (
                <div key={gi} style={{ marginBottom: 12 }}>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
                    {g.reason} · {g.key}
                  </div>
                  {g.cars.filter((c) => c.id !== car.id).map((c) => (
                    <div key={c.id} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 10, marginBottom: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <a href={`#/car/${c.id}`} style={{ color: 'var(--accent)', textDecoration: 'underline', fontWeight: 600 }}>
                          {c.registry_no}
                        </a>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {c.year} · {BODY_LABELS[c.body] || c.body} · {c.engine_label || '—'} · {c.color_name || '—'}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 4 }}>
                        {c.city || '—'}, {c.country || '—'} · ГРЗ: {c.plate || '—'} · {SOURCE_LABELS[c.source] || c.source}
                      </div>
                      {c.photos && c.photos.length ? (
                        <img src={photoSrc(c.photos[0].url)} alt={c.registry_no} style={{ width: '100%', maxHeight: 160, objectFit: 'cover', borderRadius: 4, marginTop: 6 }} loading="lazy" />
                      ) : null}
                      <div className="button-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                        <button className="btn btn--sm btn--primary" onClick={() => mergeKeepThis(c.id)} disabled={dupBusy}>
                          Слить (оставить эту)
                        </button>
                        <button className="btn btn--sm btn--ghost" onClick={() => mergeKeepOther(c.id)} disabled={dupBusy}>
                          Слить (оставить ту)
                        </button>
                        <button className="btn btn--sm btn--ghost" onClick={() => dismissDup(c.id)} disabled={dupBusy}>
                          Разные
                        </button>
                        <a className="btn btn--sm btn--ghost" href="#/merge">Все дубликаты</a>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : null}

          <div className="detail-section">
            <div className="section-head">
              <h2>Похожие машины</h2>
              <span className="count">
                {cars.filter((c) => c.id !== car.id && c.series === car.series && (
                  c.year === car.year || c.body === car.body || c.engine_label === car.engine_label ||
                  c.color_name === car.color_name || c.color_simple === car.color_simple || c.city === car.city
                )).length}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
              {cars
                .filter((c) => c.id !== car.id && c.series === car.series && (
                  c.year === car.year || c.body === car.body || c.engine_label === car.engine_label ||
                  c.color_name === car.color_name || c.color_simple === car.color_simple || c.city === car.city
                ))
                .sort((a, b) => {
                  const score = (x: Car) =>
                    (x.year === car.year ? 2 : 0) + (x.body === car.body ? 2 : 0) +
                    (x.engine_label === car.engine_label ? 3 : 0) + (x.color_name === car.color_name ? 1 : 0) +
                    (x.city === car.city ? 1 : 0);
                  return score(b) - score(a);
                })
                .slice(0, 8)
                .map((c) => (
                  <a key={c.id} href={`#/car/${c.id}`} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 8, textDecoration: 'none', color: 'inherit' }}>
                    {c.photos && c.photos.length ? (
                      <img src={photoSrc(c.photos[0].url)} alt={c.registry_no} style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', borderRadius: 4 }} loading="lazy" />
                    ) : (
                      <div style={{ width: '100%', aspectRatio: '4/3', background: 'var(--panel-2, #eee)', borderRadius: 4 }} />
                    )}
                    <div className="mono" style={{ fontSize: 11, marginTop: 6 }}>{c.registry_no}</div>
                    <div style={{ fontSize: 12 }}>{c.year} · {BODY_LABELS[c.body] || c.body}</div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {c.engine_label || '—'} · {c.color_name || c.color_simple || '—'} · {c.city || '—'}
                    </div>
                  </a>
                ))}
            </div>
            {!cars.some((c) => c.id !== car.id && c.series === car.series && (
              c.year === car.year || c.body === car.body || c.engine_label === car.engine_label ||
              c.color_name === car.color_name || c.color_simple === car.color_simple || c.city === car.city
            )) ? <p className="muted" style={{ fontSize: 13 }}>Похожих машин пока не найдено.</p> : null}
                        </div>

          {photos.some((p) => p.photo_type) ? (
            <div className="detail-section">
              <div className="section-head">
                <h2>Фото по категориям</h2>
              </div>
              {Object.entries(
                photos.reduce<Record<string, typeof photos>>((acc, p, i) => {
                  const key = p.photo_type || 'other';
                  if (!acc[key]) acc[key] = [];
                  acc[key].push(p);
                  return acc;
                }, {}),
              ).map(([type, group]) => (
                <div key={type} style={{ marginBottom: 12 }}>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
                    {TYPE_LABELS[type] || type} ({group.length})
                  </div>
                  <div className="gallery-thumbs">
                    {group.map((p) => {
                      const i = photos.indexOf(p);
                      return (
                        <button
                          key={p.id}
                          className={`gallery-thumb ${i === idx ? 'active' : ''}`}
                          onClick={() => setIdx(i)}
                          title={p.caption || ''}
                        >
                          <img src={photoSrc(p.url)} alt={p.caption || `фото ${p.id}`} loading="lazy" />
                          {p.angle ? (
                            <span
                              className="thumb-year"
                              title="Клик — исправить ракурс"
                              onClick={(e) => { e.stopPropagation(); fixAttr(p.id, 'angle'); }}
                              style={{ cursor: 'pointer' }}
                            >
                              {ANGLE_LABELS[p.angle] || p.angle}
                            </span>
                          ) : null}
                          <span
                            className="thumb-year"
                            title="Клик — исправить тип"
                            onClick={(e) => { e.stopPropagation(); fixAttr(p.id, 'photo_type'); }}
                            style={{ cursor: 'pointer', left: 'auto', right: 2 }}
                          >
                            {TYPE_LABELS[p.photo_type || 'other'] || p.photo_type}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="detail-section">
            <div className="section-head">
              <h2>История записи</h2>
              <span className="count">{(car.history || []).length} событий</span>
            </div>
            {(car.history || []).length ? (
              <ul className="timeline">
                {(car.history || []).map((h) => (
                  <li key={h.id}>
                    <time>{fmtDateTime(h.ts)}</time>
                    <div>
                      <span className="tl-action">{actionLabel(h.action)}</span>
                      {h.field ? <span className="tl-field">{h.field}: </span> : null}
                      {h.old_value ? <span className="tl-old">{h.old_value}</span> : null}
                      {h.new_value ? <span className="tl-field">{h.new_value}</span> : null}
                      {h.note ? <div className="tl-note">{h.note}</div> : null}
                      {h.field && h.action !== 'undo' && !h.reverted ? (
                        <button
                          className="btn btn--sm btn--ghost"
                          style={{ marginTop: 4, fontSize: 11 }}
                          onClick={async () => {
                            if (!window.confirm(`Отменить изменение «${h.field}»?`)) return;
                            try {
                              const r = await api.revertChange(h.id);
                              setCar(r.car);
                              toast('Изменение отменено');
                            } catch (e: any) {
                              toast(e.message, 'error');
                            }
                          }}
                        >
                          Отменить
                        </button>
                      ) : null}
                      {h.reverted ? <span className="muted" style={{ fontSize: 11, marginLeft: 6 }}>отменено</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted" style={{ fontSize: 13 }}>Запись ещё не менялась после создания.</p>
            )}
          </div>
        </div>

        <aside>
          <div className="detail-section" style={{ marginTop: 0, marginBottom: 16 }}>
            <div className="section-head">
              <h2>Найти похожие машины</h2>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
              Нажмите на признак — откроется реестр с фильтром по этому значению.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {[
                car.series ? { label: `Серия ${car.series}`, href: `#/registry?series=${encodeURIComponent(car.series)}` } : null,
                car.year ? { label: `Год ${car.year}`, href: `#/registry?year=${car.year}` } : null,
                car.body ? { label: BODY_LABELS[car.body] || car.body, href: `#/registry?body=${encodeURIComponent(car.body)}` } : null,
                car.engine_label ? { label: car.engine_label, href: `#/registry?engine=${encodeURIComponent(car.engine_label)}` } : null,
                car.displacement ? { label: `${fmtNumber(car.displacement)} см³`, href: `#/registry?displacement=${car.displacement}` } : null,
                car.power ? { label: `${car.power} л.с.`, href: `#/registry?power=${car.power}` } : null,
                car.fuel ? { label: FUEL_LABELS[car.fuel] || car.fuel, href: `#/registry?fuel=${encodeURIComponent(car.fuel)}` } : null,
                car.transmission ? { label: TRANSMISSION_LABELS[car.transmission] || car.transmission, href: `#/registry?transmission=${encodeURIComponent(car.transmission)}` } : null,
                car.drivetrain ? { label: car.drivetrain, href: `#/registry?drivetrain=${encodeURIComponent(car.drivetrain)}` } : null,
                car.color_name ? { label: car.color_name, href: `#/registry?color=${encodeURIComponent(car.color_name)}` } : null,
                car.color_simple ? { label: car.color_simple, href: `#/registry?colorSimple=${encodeURIComponent(car.color_simple)}` } : null,
                car.status ? { label: STATUS_LABELS[car.status] || car.status, href: `#/registry?status=${encodeURIComponent(car.status)}` } : null,
                car.country ? { label: car.country, href: `#/registry?country=${encodeURIComponent(car.country)}` } : null,
                car.city ? { label: car.city, href: `#/registry?city=${encodeURIComponent(car.city)}` } : null,
              ].filter(Boolean).map((x: any) => (
                <a key={x.label} className="btn btn--sm btn--ghost" href={x.href}>
                  {x.label}
                </a>
              ))}
            </div>
          </div>

          <div className="passport">
            <div className="passport-head">
              <h3>Паспорт экземпляра</h3>
              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>{car.registry_no}</span>
            </div>
            <table className="passport-table">
              <tbody>
                <Row k="Серия" v={`${car.series} · ${car.series === 'E1' ? '1977–1982' : '1982–1986'}`} />
                <Row k="Год выпуска" v={car.year} mono />
                <Row k="Дата выпуска" v={car.build_date} mono />
                <Row k="Кузов" v={BODY_LABELS[car.body] || car.body} />
                <Row k="Двери" v={car.doors} mono />
                <Row k="Двигатель" v={car.engine_label} />
                <Row k="Код мотора" v={car.engine_code} mono />
                <Row k="Объём" v={car.displacement ? `${fmtNumber(car.displacement)} см³` : null} mono />
                <Row k="Мощность" v={car.power ? `${car.power} л.с.` : null} mono />
                <Row k="Топливо" v={car.fuel ? FUEL_LABELS[car.fuel] || car.fuel : null} />
                <Row k="КПП" v={car.transmission ? TRANSMISSION_LABELS[car.transmission] || car.transmission : null} />
                <Row k="Привод" v={car.drivetrain} mono />
                                <Row k="Заводской цвет" v={car.color_name ? (
                    <span className="row-color" style={{ justifyContent: 'flex-end' }}>
                      <Swatch hex={car.color_hex} name={car.color_name} />
                      <span>{car.color_name}</span>
                    </span>
                  ) : null} />
                <Row k="Цвет" v={car.color_simple ? (
                  <span>
                    {car.color_simple}
                    {car.color_source === 'ai' ? <span className="muted" style={{ fontSize: 11 }}> · распознано нейросетью</span> : null}
                  </span>
                ) : null} />
                <Row k="Пробег" v={car.mileage !== null ? fmtKm(car.mileage) : null} mono />
                <Row k="Состояние" v={STATUS_LABELS[car.status] || car.status} />
                <Row k="Место" v={
                  <span>
                    {[car.city, car.country].filter(Boolean).join(', ')}
                    {car.city && car.city_source === 'plate' ? <span className="muted" style={{ fontSize: 11 }}> · регион определён по номерному знаку</span> : null}
                  </span>
                } />
                <Row k="VIN / номер кузова" v={car.vin} mono />
                <Row k="Гос. номер (ГРЗ)" v={car.plate ? (
                  <span>
                    {car.plate}
                    {car.plate_source === 'ocr' ? <span className="muted" style={{ fontSize: 11 }}> · распознано по фото (OCR)</span> : null}
                    {car.plate_source === 'manual' ? <span className="muted" style={{ fontSize: 11 }}> · введено вручную</span> : null}
                  </span>
                ) : null} mono />
                <Row k="Владелец" v={car.owner} />
                <Row k="Источники атрибутов" v={`цвет: ${car.color_source || '—'} · кузов: ${car.body_source || '—'} · номер: ${car.plate_source || '—'}`} />
                <Row k="Источник" v={
                  (car.sources && car.sources.length ? car.sources : [car.source]).map((s, i) => {
                    const label = SOURCE_LABELS[s] || s;
                    const url = (s === car.source && sourceLink) ? sourceLink : (SOURCE_SITES[s] || '');
                    return url ? (
                      <a key={s + i} href={url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', textDecoration: 'underline', marginRight: 6 }}>
                        {label}
                      </a>
                    ) : (
                      <span key={s + i} style={{ marginRight: 6 }}>{label}</span>
                    );
                  })
                } />
                <Row k="Добавлено" v={fmtDate(car.created_at)} mono />
                <Row k="Обновлено" v={fmtDateTime(car.updated_at)} mono />
              </tbody>
            </table>
            <div className="passport-foot">
              <span className="mono" style={{ fontSize: 9.5, color: 'var(--muted)', letterSpacing: '0.08em' }}>
                ФОТО: {allPhotos}
              </span>
              <button className="btn btn--sm btn--ghost" onClick={() => onEdit(car)}>Изменить данные</button>
            </div>
          </div>

          <div className="price-block">
            <div className="label">Цена / статус</div>
            <div className="value">
              {car.price === null ? 'не указана' : fmtPrice(car)}
            </div>
            <div className="meta">
              {STATUS_LABELS[car.status] || car.status}
              {car.city ? ` · ${car.city}` : ''}
              {car.demo ? ' · демо-запись' : ''}
            </div>
            {sourceLink ? (
              <a className="btn btn--primary" href={sourceLink} target="_blank" rel="noreferrer">
                Открыть источник
              </a>
            ) : (
              <button className="btn btn--primary" onClick={() => onEdit(car)}>Добавить ссылку</button>
            )}
            <button
              className="btn btn--ghost btn--sm"
              onClick={recognizeColor}
              disabled={recognizingColor || !(car.photos && car.photos.length)}
              title="Распознать цвет кузова по фотографии"
            >
              {recognizingColor ? 'Распознавание…' : 'Распознать цвет по фото'}
            </button>
          </div>

        </aside>
      </div>

      {prev || next ? (
        <div className="pager">
          {prev ? (
            <button onClick={() => go(`#/car/${prev.id}`)}>
              <span className="p-label">← предыдущая запись</span>
              <span className="p-title">{prev.year} · {BODY_LABELS[prev.body]}</span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>{prev.registry_no}</span>
            </button>
          ) : <span />}
          {next ? (
            <button onClick={() => go(`#/car/${next.id}`)}>
              <span className="p-label">следующая запись →</span>
              <span className="p-title">{next.year} · {BODY_LABELS[next.body]}</span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>{next.registry_no}</span>
            </button>
          ) : <span />}
        </div>
      ) : null}

      {box && active ? (
        <Lightbox
          photos={photos.map((p) => ({ url: p.url, caption: p.caption, year: p.year }))}
          startIndex={idx}
          onClose={() => setBox(false)}
          onIndexChange={setIdx}
        />
      ) : null}
    </div>
  );
}