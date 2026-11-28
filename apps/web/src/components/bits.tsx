import type { CaseStatus, ConfidenceLevel } from '@ear-witness/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CONFIDENCE_LABELS } from '../lib/copy';

export function ConfidenceChip({ level }: { level: ConfidenceLevel }) {
  return <span className={`chip chip--${level}`}>{CONFIDENCE_LABELS[level]}</span>;
}

const STATUS_TEXT: Record<CaseStatus, string> = {
  queued: 'Queued',
  running: 'Analysing',
  completed: 'Completed',
  failed: 'Failed',
};

export function StatusPill({ status }: { status: CaseStatus }) {
  return (
    <span className={`status status--${status}`}>
      <span className="status__lamp" aria-hidden="true" />
      {STATUS_TEXT[status]}
    </span>
  );
}

export function Panel({
  id,
  label,
  title,
  children,
  aside,
  className = '',
}: {
  id?: string;
  label: string;
  title?: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  const headingId = id ? `${id}-h` : undefined;
  return (
    <section className={`panel ${className}`} aria-labelledby={headingId} id={id}>
      <header className="panel__head">
        <div>
          <p className="panel__label">{label}</p>
          {title && (
            <h2 className="panel__title" id={headingId}>
              {title}
            </h2>
          )}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Readouts({
  items,
}: {
  items: { label: string; value: ReactNode; hint?: string }[];
}) {
  return (
    <dl className="readouts">
      {items.map((it) => (
        <div key={it.label} className="readout" title={it.hint}>
          <dt>{it.label}</dt>
          <dd>{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CopyLinkButton({ url }: { url: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setState('copied');
    } catch {
      setState('failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2400);
  };
  return (
    <button type="button" className="btn btn--ghost" onClick={() => void copy()}>
      <span aria-live="polite">
        {state === 'copied'
          ? 'Link copied'
          : state === 'failed'
            ? 'Copy failed: use the address bar'
            : 'Copy case link'}
      </span>
    </button>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="spinner" role="status">
      <svg viewBox="0 0 120 24" aria-hidden="true" className="spinner__wave">
        <path d="M0 12 Q 7.5 2 15 12 T 30 12 T 45 12 T 60 12 T 75 12 T 90 12 T 105 12 T 120 12 T 135 12 T 150 12" />
      </svg>
      <span>{label}</span>
    </div>
  );
}
