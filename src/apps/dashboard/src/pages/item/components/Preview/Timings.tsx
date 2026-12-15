import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { elapsed, KIND, timingRows, totalOf, type Timings as PreviewTimings } from './model.js';

// Where the preview's time went, phase by phase (§12): closed until asked
// for, with the total in its title.
export function Timings({ timings }: { timings: PreviewTimings | undefined }) {
  if (!timings) return null;

  const rows = timingRows(timings);
  if (!rows.length) return null;

  const total = totalOf(timings);
  return (
    <details className="sec">
      <summary>
        <h3>Tiempos</h3>
        <span className="m">
          {KIND[timings.kind]}
          {total !== undefined ? `, ${elapsed(total)}` : ''}
        </span>
      </summary>
      <ol className="pvt-tl">
        {rows.map((r) => (
          <li key={r.key}>
            <Dot cls={r.state} />
            <span className="t">{r.label}</span>
            <span className="w">{r.ms !== undefined ? elapsed(r.ms) : '—'}</span>
            {r.note && <span className="d">{r.note}</span>}
          </li>
        ))}
      </ol>
    </details>
  );
}
