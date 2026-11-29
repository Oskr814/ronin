import type { Metrics } from '@apps/dashboard/src/api.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { bucketLabel } from '@apps/dashboard/src/pages/metrics/format.js';

export function Movement({ m }: { m: Metrics }) {
  const rows = m.series;
  const W = 640,
    H = 190,
    pad = { l: 28, r: 34, t: 8, b: 20 };
  const max = Math.max(...rows.flatMap((r) => [r.opened, r.resolved]), 1);
  const bl = rows.map((r) => r.backlog);
  const bmax = Math.max(...bl, 1),
    bmin = Math.min(...bl) * 0.9;
  const cw = (W - pad.l - pad.r) / rows.length,
    bw = Math.min(14, cw / 3);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const yb = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (v - bmin) / (bmax - bmin || 1));
  const cx = (i: number) => pad.l + cw * i + cw / 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Issues nuevos y resueltos por ${m.days === 7 ? 'día' : 'semana'}`}>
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
        <g key={`g${i}`} className="mt-hit" {...tip(`${bucketLabel(r, m.days)}: ${r.opened} nuevos, ${r.resolved} resueltos\nbacklog ${r.backlog}`)}>
          <rect x={cx(i) - cw / 2} y={pad.t} width={cw} height={H - pad.t - pad.b} fill="transparent" />
          <rect x={cx(i) - bw - 1} y={y(r.opened)} width={bw} height={y(0) - y(r.opened)} rx="2" fill="var(--faint)" />
          <rect x={cx(i) + 1} y={y(r.resolved)} width={bw} height={y(0) - y(r.resolved)} rx="2" fill="var(--ok)" />
        </g>,
        <text key={`x${i}`} x={cx(i)} y={H - 5} textAnchor="middle">
          {bucketLabel(r, m.days)}
        </text>,
      ])}
      <polyline points={rows.map((r, i) => `${cx(i)},${yb(r.backlog)}`).join(' ')} fill="none" stroke="var(--warn)" strokeWidth="2" strokeLinejoin="round" />
      {rows.map((r, i) => (
        <circle key={i} cx={cx(i)} cy={yb(r.backlog)} r="2.6" fill="var(--warn)" />
      ))}
      <text x={W - pad.r + 6} y={yb(bl.at(-1)!) + 3} className="mt-bl">
        {bl.at(-1)}
      </text>
    </svg>
  );
}
