import type { Metrics } from '@apps/dashboard/src/api.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';

export function Histogram({ ranges }: { ranges: Metrics['resolution']['tramos'] }) {
  const total = ranges.reduce((s, t) => s + t.count, 0);
  const max = Math.max(...ranges.map((t) => t.count), 1),
    W = 360,
    H = 150,
    pb = 20,
    cw = W / ranges.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Cuánto tardan en resolverse">
      {ranges.map((t, k) => {
        const h = ((H - pb - 14) * t.count) / max,
          x = cw * k + 6;
        const col = k < 2 ? 'var(--ok)' : k < 4 ? 'var(--run)' : 'var(--warn)';
        return [
          <g
            key={`g${k}`}
            className="mt-hit"
            {...tip(`${t.label}: ${t.count} ${t.count === 1 ? 'issue' : 'issues'}${total ? ` (${Math.round((t.count / total) * 100)}%)` : ''}`)}
          >
            <rect x={x} y={H - pb - h} width={cw - 12} height={Math.max(h, 0.5)} rx="3" fill={col} opacity=".85" />
            <text x={x + (cw - 12) / 2} y={H - pb - h - 4} textAnchor="middle" className="mt-v">
              {t.count}
            </text>
          </g>,
          <text key={`x${k}`} x={x + (cw - 12) / 2} y={H - 5} textAnchor="middle">
            {t.label}
          </text>,
        ];
      })}
    </svg>
  );
}
