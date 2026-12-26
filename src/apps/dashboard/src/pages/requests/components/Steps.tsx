import { useLayoutEffect, useRef } from 'react';

// The steps a request goes through, drawn from what each side says of them:
// the team's page (requests/model.tsx) and the person's (my-requests, #1467).

export interface StepsAt {
  cur: number;
  tone: string;
  skip?: number[];
  labels: string[];
  // It's being worked now: the step's ring goes round (#1467).
  busy?: boolean;
}

export function MiniSteps({ cur, tone, skip = [], labels }: StepsAt) {
  return (
    <span className="pd-mini" aria-hidden="true">
      {labels.map((_, i) => (
        <i key={i} className={skip.includes(i) ? '' : i < cur ? 'ok' : i === cur ? tone : ''} />
      ))}
    </span>
  );
}

export function Steps({ cur, tone, skip = [], labels, busy = false }: StepsAt) {
  const bar = useRef<HTMLDivElement>(null);
  // Where they don't all fit, the one it's on is in view.
  useLayoutEffect(() => {
    const el = bar.current;
    const now = el?.querySelectorAll<HTMLElement>('.st')[Math.min(cur, labels.length - 1)];
    if (el && now) el.scrollLeft = now.offsetLeft - el.offsetLeft + now.offsetWidth - el.clientWidth + 16;
  }, [cur, labels.length]);

  return (
    <div className="pd-steps" ref={bar}>
      {labels.map((label, i) => {
        const cls = skip.includes(i) ? 'skip' : i < cur ? 'ok' : i === cur ? tone : '';
        return [
          i ? <span key={`l${i}`} className={`ln ${i <= cur && !skip.includes(i) ? 'ok' : ''}`} /> : null,
          <span key={i} className={`st ${cls}${busy && i === cur ? ' working' : ''}`}>
            <span className="b">{cls === 'ok' ? '✓' : i + 1}</span>
            {label}
          </span>,
        ];
      })}
    </div>
  );
}
