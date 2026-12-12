// How much of something is done, as a small ring (#960, #954): blue while it
// goes, green once all is done. It goes next to its words («3 / 7 vistos»),
// which say the same for a screen reader.
const R = 5.5;
const C = 2 * Math.PI * R;

export function ProgressRing({ done, total }: { done: number; total: number }) {
  const complete = total > 0 && done >= total;
  const part = total > 0 ? Math.min(done / total, 1) : 0;

  return (
    <svg className={`pring${complete ? ' done' : ''}`} width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r={R} fill="none" stroke="var(--rule)" strokeWidth="2" />
      <circle
        cx="7"
        cy="7"
        r={R}
        fill="none"
        stroke={complete ? 'var(--ok)' : 'var(--run)'}
        strokeWidth="2"
        strokeDasharray={`${part * C} ${C}`}
        transform="rotate(-90 7 7)"
      />
    </svg>
  );
}
