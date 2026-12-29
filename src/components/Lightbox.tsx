import { useEffect, useRef, useState } from 'react';

export type LightboxPhoto = { url: string; caption?: string | null; year?: number | null };

export default function Lightbox({
  photos,
  startIndex = 0,
  onClose,
  onIndexChange,
}: {
  photos: LightboxPhoto[];
  startIndex?: number;
  onClose: () => void;
  onIndexChange?: (i: number) => void;
}) {
  const [idx, setIdx] = useState(Math.min(startIndex, Math.max(photos.length - 1, 0)));
  useEffect(() => { onIndexChange?.(idx); }, [idx]);
  const [scale, setScale] = useState(1);
  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const dragRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const total = photos.length;

  const reset = () => {
    setScale(1);
    setTx(0);
    setTy(0);
  };

  const step = (delta: number) => {
    if (!total) return;
    setIdx((i) => (i + delta + total) % total);
    reset();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === '+' || e.key === '=') setScale((s) => Math.min(s * 1.25, 8));
      else if (e.key === '-') setScale((s) => Math.max(s / 1.25, 0.5));
      else if (e.key === '0') reset();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [total]);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setScale((s) => Math.min(Math.max(s * factor, 0.5), 8));
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (scale <= 1) return;
    dragRef.current = { x: e.clientX, y: e.clientY, tx, ty };
  };
  const onMouseMove = (e: React.MouseEvent) => {
    const d = dragRef.current;
    if (!d) return;
    setTx(d.tx + (e.clientX - d.x));
    setTy(d.ty + (e.clientY - d.y));
  };
  const onMouseUp = () => {
    dragRef.current = null;
  };

  if (!total) return null;
  const active = photos[idx];

  return (
    <div className="lightbox" onClick={() => { if (scale === 1) onClose(); }}>
      <button className="btn lightbox-close" onClick={onClose}>закрыть ✕</button>
      <div
        style={{ overflow: 'hidden', cursor: scale > 1 ? 'grab' : 'default' }}
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      >
        <img
          src={active.url}
          alt={active.caption || ''}
          onClick={(e) => e.stopPropagation()}
          style={{
            transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
            transformOrigin: 'center center',
            transition: dragRef.current ? 'none' : 'transform 0.1s ease',
            userSelect: 'none',
          }}
          draggable={false}
        />
      </div>
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => step(-1)}>‹ назад</button>
        <span>{idx + 1} / {total}</span>
        <button onClick={() => step(1)}>вперёд ›</button>
        <span style={{ opacity: 0.6 }}>{active.caption || (active.year ? String(active.year) : '')}</span>
        <span style={{ marginLeft: 8 }}>масштаб {scale.toFixed(2)}×</span>
        <button onClick={() => setScale((s) => Math.min(s * 1.25, 8))}>+</button>
        <button onClick={() => setScale((s) => Math.max(s / 1.25, 0.5))}>−</button>
        <button onClick={reset}>сброс</button>
      </div>
      <div className="muted" style={{ marginTop: 8, fontSize: 11, color: '#999' }}>
        Колесо мыши — зум, перетаскивание — панорама, ←/→ — фото, +/-/0 — масштаб/сброс, Esc — закрыть
      </div>
    </div>
  );
}
