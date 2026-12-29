import React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Car, Photo } from '../types';
import { api } from '../lib/api';
import { photoSrc } from '../lib/photoUrl';
import { go } from '../lib/router';
import Lightbox from './Lightbox';

/** Пример номера для placeholder в зависимости от страны учёта. */
function platePlaceholder(country: string): string {
  const c = (country || '').toLowerCase().trim();
  if (!c || c.includes('росс') || c === 'ru') return 'А 158 НМ 22';
  if (c.includes('белар') || c === 'by') return '1234 АВ-1';
  if (c.includes('украин') || c === 'ua') return 'АА 1234 ВВ';
  if (c.includes('казах') || c === 'kz') return '123 АВС 01';
  if (c.includes('узбек') || c === 'uz') return '01 А 123 ВС';
  if (c.includes('кирг') || c.includes('кырг') || c === 'kg') return '01 1234 АВ';
  if (c.includes('молдов') || c === 'md') return 'AB 123 CD';
  if (c.includes('армен') || c === 'am') return '01 AA 123';
  if (c.includes('азерб') || c === 'az') return '01 AB 234';
  if (c.includes('ссср') || c === 'su') return 'А 1234 БВ';
  return 'AB 1234 CD';
}

/** Насколько фото годится для чтения номера: сначала зад/перед и объявления. */
function photoScore(photo: Photo): number {
  const text = `${photo.caption || ''} ${photo.kind || ''} ${photo.url || ''}`.toLowerCase();
  let score = 0;
  if (/зад|сзади|сзаду|rear|back/.test(text)) score += 5;
  if (/номер|грз|plate|таблич/.test(text)) score += 4;
  if (/объявлен|listing|preview/.test(text)) score += 2;
  if (/салон|интерьер|двигател|мотор|документ|engine|interior/.test(text)) score -= 6;
  if (photo.year) score += 0.5;
  return score;
}

export default function AnnotatePage({ cars, toast, reload }: { cars: Car[]; toast?: (msg: string, tone?: 'ok' | 'error') => void; reload?: () => void }) {

  const [idx, setIdx] = useState(0);
  const [plate, setPlate] = useState('');
  const [country, setCountry] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [box, setBox] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrPlates, setOcrPlates] = useState<string[]>([]);
  const [ocrText, setOcrText] = useState('');
  const [photoIdx, setPhotoIdx] = useState(0);
  const [zoom, setZoom] = useState(2.4);
  const [band, setBand] = useState(0.55);
  const [enhance, setEnhance] = useState(true);
  const [view, setView] = useState<'queue' | 'list'>('queue');
  const [fSeries, setFSeries] = useState('');
  const [fBody, setFBody] = useState('');
  const [fYear, setFYear] = useState('');
  const [fCountry, setFCountry] = useState('');
  const [fQ, setFQ] = useState('');

  const queue = useMemo(() => {
    const q = fQ.trim().toLowerCase();
    return cars
      .filter((c) => !c.plate && c.plate_source !== 'none' && c.photos && c.photos.length > 0)
      .filter((c) => (fSeries ? c.series === fSeries : true))
      .filter((c) => (fBody ? c.body === fBody : true))
      .filter((c) => (fYear ? String(c.year) === fYear : true))
      .filter((c) => (fCountry ? (c.country || '').toLowerCase().includes(fCountry.toLowerCase()) : true))
      .filter((c) => {
        if (!q) return true;
        const hay = [c.registry_no, c.city, c.country, c.color_name, c.engine_label].map((v) => String(v || '').toLowerCase()).join(' ');
        return hay.includes(q);
      })
      .sort((a, b) => (b.photos?.length || 0) - (a.photos?.length || 0));
  }, [cars, fSeries, fBody, fYear, fCountry, fQ]);

  useEffect(() => {
    if (idx >= queue.length) setIdx(Math.max(0, queue.length - 1));
  }, [queue.length, idx]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [imgSize, setImgSize] = useState({ w: 0, h: 0 });
  const [crop, setCrop] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);

  const car = queue[idx] || null;

  // Лучшее для чтения номера фото — первым (идея 8).
  const photos = useMemo(() => {
    return (car?.photos || [])
      .map((p, i) => ({ photo: p, score: photoScore(p), i }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map((entry) => entry.photo);
  }, [car?.id]);

  useEffect(() => {
    if (!car) return;
    setPlate(car.plate || '');
    setCountry(car.country || '');
    setPhotoIdx(0);
    setOcrPlates([]);
    setOcrText('');
    setCrop(null);
    setImgSize({ w: 0, h: 0 });
  }, [car?.id]);

  const photo = photos[photoIdx] || photos[0] || null;

  const manualHints = useMemo(() => {
    return (cars || []).filter((c: any) => c.plate_source === 'manual' && c.plate).map((c: any) => c.plate as string);
  }, [cars]);

  const posFromEvent = (e: React.MouseEvent<HTMLImageElement>) => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    const sx = img.naturalWidth / rect.width;
    const sy = img.naturalHeight / rect.height;
    return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
  };
  const onMouseDown = (e: React.MouseEvent<HTMLImageElement>) => {
    e.preventDefault();
    const p = posFromEvent(e);
    if (!p) return;
    setDragging(true);
    setDragStart(p);
    setCrop({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const onMouseMove = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!dragging || !dragStart) return;
    const p = posFromEvent(e);
    if (!p) return;
    setCrop({ x: dragStart.x, y: dragStart.y, w: p.x - dragStart.x, h: p.y - dragStart.y });
  };
  const onMouseUp = () => {
    setDragging(false);
    setDragStart(null);
  };
  const resetCrop = () => setCrop(null);

  // Крупный план нижней части кадра с усилением контраста (идея 2).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !photo) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const cw = canvas.width;
      const ch = canvas.height;
      const sw = Math.max(20, img.naturalWidth / zoom);
      const sy = img.naturalHeight * band;
      const sh = Math.max(20, img.naturalHeight - sy);
      const sx = (img.naturalWidth - sw) / 2;
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, cw, ch);
      ctx.filter = enhance ? 'grayscale(1) contrast(1.8) brightness(1.08)' : 'none';
      const scale = Math.max(cw / sw, ch / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      ctx.drawImage(img, sx, sy, sw, sh, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
      ctx.filter = 'none';
    };
    img.src = photo.url;
    return () => {
      cancelled = true;
    };
  }, [photo?.url, zoom, band, enhance]);

  useEffect(() => {
    const canvas = cropCanvasRef.current;
    if (!canvas || !photo || !crop || Math.abs(crop.w) < 5 || Math.abs(crop.h) < 5) return;
    const img = new Image();
    img.onload = () => {
      const sx = Math.min(crop.x, crop.x + crop.w);
      const sy = Math.min(crop.y, crop.y + crop.h);
      const sw = Math.abs(crop.w);
      const sh = Math.abs(crop.h);
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    };
    img.src = photo.url;
  }, [crop, photo?.url]);

  const runOcrCrop = async () => {
    if (!photo || !crop || Math.abs(crop.w) < 5 || Math.abs(crop.h) < 5) {
      toast?.('Сначала выделите номер прямоугольником', 'error');
      return;
    }
    setOcrBusy(true);
    setOcrPlates([]);
    setOcrText('');
    try {
      const sx = Math.min(crop.x, crop.x + crop.w);
      const sy = Math.min(crop.y, crop.y + crop.h);
      const sw = Math.abs(crop.w);
      const sh = Math.abs(crop.h);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('не удалось загрузить фото'));
        img.src = photo.url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas недоступен');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const res = await api.recognizePlate(dataUrl, manualHints);
      setOcrText(res.text || '');
      const plates = res.plates || res.candidates || [];
      setOcrPlates(plates);
      if (plates.length) {
        setPlate(plates[0]);
        toast?.(`OCR: ${plates.join(', ')}`);
      } else {
        toast?.('OCR не нашёл номер — введите вручную', 'error');
      }
    } catch (e: any) {
      toast?.(e.message || 'OCR не удался', 'error');
    } finally {
      setOcrBusy(false);
    }
  };

  const advance = () => {
    setIdx((i) => Math.min(i + 1, queue.length));
  };

  const save = async () => {
    if (!car) return;
    const p = plate.trim();
    if (!p) {
      toast?.('Введите номер или нажмите «Пропустить»', 'error');
      return;
    }
    setBusy(true);
    try {
      let extra: Record<string, unknown> = {};
      try {
        const v = await api.validatePlate(p, country.trim() || car.country);
        if (v.region && !car.city) {
          extra = { city: v.region, city_source: 'plate' };
        }
      } catch { /* ignore */ }
      await api.updateCar(car.id, { plate: p, country: country.trim() || car.country, ...extra });
      setDone((d) => d + 1);
      toast?.(`Сохранено: ${p}`);
      reload?.();
      advance();
    } catch (e: any) {
      toast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const skip = () => advance();

  const markNoPlate = async () => {
    if (!car) return;
    setBusy(true);
    try {
      await api.updateCar(car.id, { plate_source: 'none' });
      toast?.('Отмечено: номера нет');
      reload?.();
      advance();
    } catch (e: any) {
      toast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const runOcr = async () => {
    if (!photo) return;
    setOcrBusy(true);
    setOcrPlates([]);
    setOcrText('');
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('не удалось загрузить фото'));
        img.src = photo.url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas недоступен');
      ctx.drawImage(img, 0, 0);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const res = await api.recognizePlate(dataUrl, manualHints);
      setOcrText(res.text || '');
      const plates = res.plates || res.candidates || [];
      setOcrPlates(plates);
      if (plates.length) {
        setPlate(plates[0]);
        toast?.(`OCR: ${plates.join(', ')}`);
      } else {
        toast?.('OCR не нашёл номер — введите вручную', 'error');
      }
    } catch (e: any) {
      toast?.(e.message || 'OCR не удался', 'error');
    } finally {
      setOcrBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.target as HTMLElement)?.tagName === 'INPUT') {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [car, plate, country]);

  if (queue.length === 0) {
    return (
      <div className="wrap">
        <div className="page-head">
          <div className="eyebrow">Разметка номеров</div>
          <h1>Очередь пуста</h1>
        </div>
        <div className="empty-state">
          <h3>Все машины с фото уже имеют номер</h3>
          <p>Новых записей для разметки нет.</p>
          <button className="btn" onClick={() => go('#/')}>В реестр</button>
        </div>
      </div>
    );
  }

  if (!car) {
    return (
      <div className="wrap">
        <div className="page-head">
          <div className="eyebrow">Разметка номеров</div>
          <h1>Готово</h1>
        </div>
        <div className="empty-state">
          <h3>Очередь пройдена</h3>
          <p>Сохранено в этой сессии: {done}. Всего в очереди было {queue.length}.</p>
          <button className="btn" onClick={() => go('#/')}>В реестр</button>
        </div>
      </div>
    );
  }

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="eyebrow">Разметка номеров</div>
        <h1>Машина {idx + 1} из {queue.length}</h1>
        <p>
          Введите номер как на фото. Enter — сохранить и перейти дальше, «Пропустить» — без изменения.
          Сохранено в этой сессии: {done}.
        </p>
      </div>

      <div className="button-row" style={{ marginBottom: 16, flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button className={`btn btn--sm ${view === 'queue' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setView('queue')}>По одной</button>
        <button className={`btn btn--sm ${view === 'list' ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setView('list')}>Список ({queue.length})</button>
        <span style={{ marginLeft: 8, opacity: 0.6, fontSize: 12 }}>Фильтры:</span>
        <select value={fSeries} onChange={(e) => setFSeries(e.target.value)} style={{ fontSize: 12 }}>
          <option value="">Все серии</option>
          <option value="E1">E1</option>
          <option value="E2">E2</option>
        </select>
        <select value={fBody} onChange={(e) => setFBody(e.target.value)} style={{ fontSize: 12 }}>
          <option value="">Все кузова</option>
          <option value="sedan2">Седан 2дв</option>
          <option value="sedan4">Седан 4дв</option>
          <option value="caravan3">Универсал 3дв</option>
          <option value="caravan5">Универсал 5дв</option>
        </select>
        <select value={fYear} onChange={(e) => setFYear(e.target.value)} style={{ fontSize: 12 }}>
          <option value="">Все годы</option>
          {Array.from(new Set(cars.map((c) => c.year))).sort().map((y) => (
            <option key={y} value={String(y)}>{y}</option>
          ))}
        </select>
        <input type="text" placeholder="Страна" value={fCountry} onChange={(e) => setFCountry(e.target.value)} style={{ fontSize: 12, width: 100 }} />
        <input type="text" placeholder="Поиск" value={fQ} onChange={(e) => setFQ(e.target.value)} style={{ fontSize: 12, width: 120 }} />
      </div>

      {view === 'list' ? (
        <div className="panel">
          <div className="panel-body" style={{ maxHeight: '70vh', overflow: 'auto' }}>
            <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border)' }}>
                  <th style={{ padding: 4 }}>Фото</th>
                  <th style={{ padding: 4 }}>Реестр</th>
                  <th style={{ padding: 4 }}>Год</th>
                  <th style={{ padding: 4 }}>Кузов</th>
                  <th style={{ padding: 4 }}>Цвет</th>
                  <th style={{ padding: 4 }}>Город/страна</th>
                  <th style={{ padding: 4 }}></th>
                </tr>
              </thead>
              <tbody>
                {queue.map((c) => (
                  <tr key={c.id} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: 4 }}>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {(c.photos || []).slice(0, 3).map((p) => (
                          <img key={p.id} src={p.url} alt="" style={{ width: 48, height: 36, objectFit: 'cover', borderRadius: 3, background: '#111' }} />
                        ))}
                        {(c.photos || []).length > 3 ? <span style={{ fontSize: 10, alignSelf: 'center' }}>+{c.photos.length - 3}</span> : null}
                      </div>
                    </td>
                    <td style={{ padding: 4 }}><a href={`#/car/${c.id}`}>{c.registry_no}</a><div style={{ fontSize: 10, opacity: 0.6 }}>{c.plate || '—'}</div></td>
                    <td style={{ padding: 4 }}>{c.year}</td>
                    <td style={{ padding: 4 }}>{c.body}</td>
                    <td style={{ padding: 4 }}>{c.color_simple || c.color_name || '—'}</td>
                    <td style={{ padding: 4 }}>{[c.city, c.country].filter(Boolean).join(', ') || '—'}</td>
                    <td style={{ padding: 4 }}>
                      <button className="btn btn--sm btn--ghost" onClick={() => { setView('queue'); setIdx(queue.indexOf(c)); }}>Разметить</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {queue.length === 0 ? <p className="muted" style={{ padding: 8 }}>Нет машин по фильтру.</p> : null}
          </div>
        </div>
      ) : null}

      {view === 'queue' ? (
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 360px', gap: 24, alignItems: 'start' }}>
        <div>
          {photo ? (
            <div style={{ position: 'relative', display: 'inline-block', width: '100%' }}>
              <img
                ref={imgRef}
                src={photo.url}
                alt={car.registry_no}
                draggable={false}
                onLoad={(e) => setImgSize({ w: (e.target as HTMLImageElement).naturalWidth, h: (e.target as HTMLImageElement).naturalHeight })}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseUp}
                style={{ width: '100%', maxHeight: '60vh', objectFit: 'contain', background: '#111', borderRadius: 6, cursor: 'crosshair', userSelect: 'none' }}
              />
              {crop && imgSize.w > 0 && imgSize.h > 0 && Math.abs(crop.w) > 2 && Math.abs(crop.h) > 2 ? (
                <div
                  style={{
                    position: 'absolute',
                    left: `${(Math.min(crop.x, crop.x + crop.w) / imgSize.w) * 100}%`,
                    top: `${(Math.min(crop.y, crop.y + crop.h) / imgSize.h) * 100}%`,
                    width: `${(Math.abs(crop.w) / imgSize.w) * 100}%`,
                    height: `${(Math.abs(crop.h) / imgSize.h) * 100}%`,
                    border: '2px solid #ff3b30',
                    background: 'rgba(255, 59, 48, 0.18)',
                    pointerEvents: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              ) : null}
            </div>
          ) : (
            <div className="muted">Фото нет</div>
          )}

          {photo && crop && Math.abs(crop.w) >= 5 && Math.abs(crop.h) >= 5 ? (
            <section className="panel" style={{ marginTop: 12 }}>
              <div className="panel-head">
                <h2>Выделенный участок (кроп)</h2>
                <button className="btn btn--ghost btn--sm" onClick={resetCrop}>Сбросить</button>
              </div>
              <div className="panel-body">
                <canvas ref={cropCanvasRef} style={{ width: '100%', background: '#111', borderRadius: 6, display: 'block' }} />
                <div className="button-row" style={{ marginTop: 8, gap: 8 }}>
                  <button className="btn btn--ghost btn--sm" onClick={runOcrCrop} disabled={ocrBusy || busy}>
                    {ocrBusy ? 'Распознавание…' : 'Распознать выделенный участок'}
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          <section className="panel" style={{ marginTop: 12 }}>
            <div className="panel-head">
              <h2>Крупный план номера</h2>
              <span className="mono" style={{ fontSize: 11, opacity: 0.6 }}>увеличение ×{zoom.toFixed(1)}</span>
            </div>
            <div className="panel-body">
              <canvas
                ref={canvasRef}
                width={960}
                height={320}
                style={{ width: '100%', background: '#111', borderRadius: 6, display: 'block' }}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 10, alignItems: 'center', fontSize: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  Увеличение
                  <input type="range" min={1} max={5} step={0.2} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  Верх кадра
                  <input type="range" min={0.2} max={0.85} step={0.05} value={band} onChange={(e) => setBand(Number(e.target.value))} />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="checkbox" checked={enhance} onChange={(e) => setEnhance(e.target.checked)} />
                  Ч/б и контраст
                </label>
              </div>
              <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
                Крупный план режет нижнюю часть кадра и усиливает контраст — номер на мелких и наклонных
                снимках читается лучше. Ползунки подстраивают область под конкретное фото.
              </div>
            </div>
          </section>

          {photos.length > 1 ? (
            <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {photos.map((p, i) => (
                <div key={p.id} style={{ position: 'relative' }}>
                  <img src={photoSrc(p.url)} alt="" onClick={() => setPhotoIdx(i)} style={{ width: 90, height: 60, objectFit: 'cover', borderRadius: 4, cursor: 'pointer', outline: i === photoIdx ? '2px solid var(--accent)' : 'none' }} />
                  {i === 0 ? <span style={{ position: 'absolute', left: 3, top: 3, fontSize: 9, background: 'rgba(0,0,0,.65)', color: '#fff', padding: '1px 4px', borderRadius: 3 }}>лучшее</span> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="panel">
          <div className="panel-head">
            <h2>{car.registry_no}</h2>
          </div>
          <div className="panel-body">
            <div className="mono" style={{ fontSize: 12, marginBottom: 12, opacity: 0.7 }}>
              {car.year} · {car.plate || '—'} · {car.series} · {car.body} · {car.engine_label || '—'} · {car.color_name || '—'}
              <br />
              {car.city || '—'}, {car.country || '—'}
            </div>
            <div className="field" style={{ marginBottom: 10 }}>
              <label>Гос. номер (как на фото)</label>
              <input
                type="text"
                value={plate}
                onChange={(e) => setPlate(e.target.value)}
                placeholder={platePlaceholder(country.trim() || car?.country || '')}
                autoFocus
              />
            </div>
            <div className="field" style={{ marginBottom: 14 }}>
              <label>Страна (учёт)</label>
              <input
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="Россия"
              />
            </div>
            <div style={{ marginBottom: 12 }}>
              <button className="btn btn--ghost btn--sm" onClick={runOcr} disabled={ocrBusy || busy}>
                {ocrBusy ? 'Распознавание…' : 'Распознать номер (OCR)'}
              </button>
              {ocrPlates.length ? (
                <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {ocrPlates.map((p) => (
                    <button key={p} className="btn btn--sm btn--primary" onClick={() => setPlate(p)}>{p}</button>
                  ))}
                </div>
              ) : null}
              {ocrText && !ocrPlates.length ? (
                <div className="mono" style={{ marginTop: 8, fontSize: 11, opacity: 0.6, whiteSpace: 'pre-wrap' }}>{ocrText.slice(0, 400)}</div>
              ) : null}
            </div>
            <div className="button-row" style={{ justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn--ghost btn--sm" onClick={skip} disabled={busy}>Пропустить</button>
              <button className="btn btn--ghost btn--sm" onClick={markNoPlate} disabled={busy} title="Ни на одной фотографии номера нет">Нет номера</button>
              <button className="btn btn--primary btn--sm" onClick={save} disabled={busy}>
                {busy ? 'Сохранение…' : 'Сохранить и далее'}
              </button>
            </div>
            <div className="button-row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
              <button className="btn btn--ghost btn--sm" onClick={() => setIdx((i) => Math.max(0, i - 1))} disabled={idx === 0}>← Назад</button>
              <a className="btn btn--ghost btn--sm" href={`#/car/${car.id}`}>Открыть карточку</a>
            </div>
          </div>
        </div>
      </div>
      ) : null}

      {box && photo ? (
        <Lightbox
          photos={photos.map((p) => ({ url: p.url, caption: p.caption, year: p.year }))}
          startIndex={photos.indexOf(photo)}
          onClose={() => setBox(false)}
        />
      ) : null}
    </div>
  );
}
