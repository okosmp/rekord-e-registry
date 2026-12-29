import type { ReactNode } from 'react';
import { STATUS_LABELS } from '../lib/format';

export function SeriesChip({ series }: { series: string }) {
  return <span className={`chip ${series === 'E1' ? 'chip--e1' : 'chip--e2'}`}>{series === 'E1' ? 'E1 · 1977–82' : 'E2 · 1982–86'}</span>;
}

export function StatusChip({ status }: { status: string }) {
  return <span className={`chip chip--${status}`}>{STATUS_LABELS[status] || status}</span>;
}

export function Chip({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className={`chip ${tone ? `chip--${tone}` : ''}`}>{children}</span>;
}

export function Swatch({ hex, name }: { hex?: string | null; name?: string | null }) {
  if (!hex) return <span className="swatch" style={{ background: 'transparent', borderStyle: 'dashed' }} title={name || 'цвет не указан'} />;
  return <span className="swatch" style={{ background: hex }} title={name || hex} />;
}

export function Field({
  label,
  hint,
  children,
  className = '',
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`field ${className}`}>
      <label>{label}</label>
      {children}
      {hint ? <span className="form-hint">{hint}</span> : null}
    </div>
  );
}
