// The steps a request goes through, drawn from what each side says of them:
// the team's page (requests/model.tsx) and the person's (my-requests, #1467).

export interface StepsAt {
  cur: number;
  tone: string;
  skip?: number[];
  labels: string[];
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

export function Steps({ cur, tone, skip = [], labels }: StepsAt) {
  return (
    <div className="pd-steps">
      {labels.map((label, i) => {
        const cls = skip.includes(i) ? 'skip' : i < cur ? 'ok' : i === cur ? tone : '';
        return [
          i ? <span key={`l${i}`} className={`ln ${i <= cur && !skip.includes(i) ? 'ok' : ''}`} /> : null,
          <span key={i} className={`st ${cls}`}>
            <span className="b">{cls === 'ok' ? '✓' : i + 1}</span>
            {label}
          </span>,
        ];
      })}
    </div>
  );
}
