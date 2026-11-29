import type { SubscriptionAccount } from '@apps/dashboard/src/api.js';
import { DAY_MS, isMobile, pct } from '@apps/dashboard/src/lib/format.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { day, when } from '@apps/dashboard/src/pages/metrics/format.js';
import { ALL, OTHERS, RONIN } from './colors.js';

// The week in course: the cumulative use, ronin's estimated part under the
// others', the projection to the reset and a mark for the last measurement.
export function WeekChart({ c }: { c: SubscriptionAccount }) {
  const w = c.week!;
  const narrow = isMobile();
  const W = narrow ? 360 : 640,
    H = narrow ? 220 : 210,
    pad = { l: 34, r: narrow ? 30 : 42, t: 12, b: 26 };
  const start = Date.parse(w.start),
    end = Date.parse(w.resetsAt);
  const x = (ms: number) => pad.l + ((ms - start) / (end - start)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - Math.min(v, 1)) * (H - pad.t - pad.b);
  const pts = [{ at: w.start, used: 0, ronin: w.ronin === null ? null : 0 }, ...w.series];
  const line = (key: (p: (typeof pts)[number]) => number) => pts.map((p) => `${x(Date.parse(p.at))},${y(key(p))}`).join(' L');
  const last = pts.at(-1)!;
  const lx = x(Date.parse(last.at));
  const out = w.projection.exhaustsAt && Date.parse(w.projection.exhaustsAt) < end;
  const px = out ? x(Date.parse(w.projection.exhaustsAt!)) : x(end);
  const pv = out ? 1 : w.projection.close;
  const xs = pts.map((p) => x(Date.parse(p.at)));
  const days: number[] = [];
  for (let d = 0; d < 7; d += narrow ? 2 : 1) days.push(d);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Uso de la semana de ${c.account}`}>
      {(narrow ? [0, 0.5] : [0, 0.25, 0.5, 0.75]).map((v) => [
        <line key={`l${v}`} x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--rule)" strokeDasharray={v ? '2 3' : undefined} />,
        <text key={`t${v}`} x={pad.l - 6} y={y(v) + 3} textAnchor="end">
          {v * 100}%
        </text>,
      ])}
      <line x1={pad.l} x2={W - pad.r} y1={y(1)} y2={y(1)} stroke="var(--muted)" />
      <text x={pad.l - 6} y={y(1) + 3} textAnchor="end">
        100%
      </text>
      {days.map((d) => (
        <text key={`d${d}`} x={x(start + (d + 0.5) * DAY_MS)} y={H - 8} textAnchor="middle">
          {day(start + d * DAY_MS)}
        </text>
      ))}
      {w.ronin === null ? (
        <path d={`M${x(start)},${y(0)} L${line((p) => p.used)} L${lx},${y(0)} Z`} fill={ALL} opacity=".55" />
      ) : (
        <>
          <path d={`M${x(start)},${y(0)} L${line((p) => p.ronin!)} L${lx},${y(0)} Z`} fill={RONIN} opacity=".9" />
          <path
            d={`M${line((p) => p.used)} L${[...pts]
              .reverse()
              .map((p) => `${x(Date.parse(p.at))},${y(p.ronin!)}`)
              .join(' L')} Z`}
            fill={OTHERS}
            opacity=".9"
          />
        </>
      )}
      <path d={`M${lx},${y(last.used)} L${px},${y(pv)}`} stroke="var(--ink-2)" strokeWidth="2" strokeDasharray="4 4" fill="none" />
      <text x={px + 5} y={y(pv) + 4} style={{ fill: 'var(--ink-2)' }}>
        {out ? 'tope' : pct(Math.min(pv, 1))}
      </text>
      <line x1={lx} x2={lx} y1={pad.t} y2={H - pad.b} stroke="var(--hanko)" strokeWidth="1.5" />
      {/* One hit area per measurement, from halfway to the one before to halfway to the next. */}
      {w.series.map((p, i) => {
        const a = (xs[i] + xs[i + 1]) / 2,
          b = i + 2 < xs.length ? (xs[i + 1] + xs[i + 2]) / 2 : xs[i + 1] + 6;
        const text = `${when(p.at)}\nUsado: ${pct(p.used)} de la semana${p.ronin === null ? '' : `\nronin: ${pct(p.ronin)} · otros: ${pct(p.used - p.ronin)}`}`;
        return (
          <g key={p.at} className="mt-hit" {...tip(text)}>
            <rect x={a} y={pad.t} width={Math.max(b - a, 2)} height={H - pad.t - pad.b} fill="transparent" />
          </g>
        );
      })}
    </svg>
  );
}
