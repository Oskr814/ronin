import type { RequestMetrics as Data } from '@apps/dashboard/src/api.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { bucketLabel } from '@apps/dashboard/src/pages/metrics/format.js';

export function Movement({ m }: { m: Data }) {
  const rows = m.series;
  const W = 640,
    H = 170,
    pad = { l: 28, r: 8, t: 8, b: 20 };
  const max = Math.max(...rows.flatMap((r) => [r.opened, r.delivered]), 1);
  const cw = (W - pad.l - pad.r) / rows.length,
    bw = Math.min(14, cw / 3);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const cx = (i: number) => pad.l + cw * i + cw / 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Pedidos nuevos y entregados por ${m.days === 7 ? 'día' : 'semana'}`}>
      {[0, 1, 2, 3, 4].map((k) => {
        const v = Math.round((max * k) / 4);
        return [
          <line key={`l${k}`} x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--rule)" strokeDasharray={k ? '2 3' : undefined} />,
          <text key={`t${k}`} x={pad.l - 6} y={y(v) + 3} textAnchor="end">
            {v}
          </text>,
        ];
      })}
      {rows.map((r, i) => [
        <g key={`g${i}`} className="mt-hit" {...tip(`${bucketLabel(r, m.days)}: ${r.opened} nuevos, ${r.delivered} entregados`)}>
          <rect x={cx(i) - cw / 2} y={pad.t} width={cw} height={H - pad.t - pad.b} fill="transparent" />
          <rect x={cx(i) - bw - 1} y={y(r.opened)} width={bw} height={y(0) - y(r.opened)} rx="2" fill="var(--faint)" />
          <rect x={cx(i) + 1} y={y(r.delivered)} width={bw} height={y(0) - y(r.delivered)} rx="2" fill="var(--ok)" />
        </g>,
        <text key={`x${i}`} x={cx(i)} y={H - 5} textAnchor="middle">
          {bucketLabel(r, m.days)}
        </text>,
      ])}
    </svg>
  );
}
