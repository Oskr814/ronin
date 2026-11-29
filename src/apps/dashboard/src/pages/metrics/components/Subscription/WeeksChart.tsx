import type { SubscriptionAccount } from '@apps/dashboard/src/api.js';
import { isMobile, pct } from '@apps/dashboard/src/lib/format.js';
import { tip } from '@apps/dashboard/src/lib/tip.js';
import { day } from '@apps/dashboard/src/pages/metrics/format.js';
import { ALL, OTHERS, RONIN } from './colors.js';

// How each of the last weeks closed, and the one in course at the end.
export function WeeksChart({ c }: { c: SubscriptionAccount }) {
  const narrow = isMobile();
  // On the phone, only the day of the month: eight weekdays don't fit.
  const weeks: Array<{
    close: number;
    ronin: number | null;
    others: number | null;
    unused: number;
    label: string;
    cur: boolean;
    limitHits?: number;
    resetsAt?: string;
  }> = c.weeks.map((w) => ({ ...w, label: narrow ? String(new Date(Date.parse(w.resetsAt) - 1).getDate()) : day(Date.parse(w.resetsAt) - 1), cur: false }));
  if (c.week)
    weeks.push({
      close: c.week.used,
      ronin: c.week.ronin,
      others: c.week.others,
      unused: 1 - c.week.used,
      label: 'esta',
      cur: true,
      limitHits: c.week.fiveHour.limitHits,
    });
  const W = narrow ? 360 : 420,
    H = 210,
    pad = { l: 34, r: 8, t: 14, b: 26 };
  const cw = (W - pad.l - pad.r) / Math.max(weeks.length, 4),
    bw = Math.min(cw - 10, 36);
  const y = (v: number) => pad.t + (1 - Math.min(v, 1)) * (H - pad.t - pad.b);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Cómo cerró cada semana de ${c.account}`}>
      {[0, 0.5, 1].map((v) => [
        <line key={`l${v}`} x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--rule)" strokeDasharray={v === 0.5 ? '2 3' : undefined} />,
        <text key={`t${v}`} x={pad.l - 6} y={y(v) + 3} textAnchor="end">
          {v * 100}%
        </text>,
      ])}
      {weeks.map((w, i) => {
        const cx = pad.l + i * cw + (cw - bw) / 2;
        const op = w.cur ? '.65' : undefined;
        const text = `${w.cur ? 'Semana en curso' : `Semana que cerró el ${day(Date.parse(w.resetsAt!) - 1)}`}\n${w.cur ? 'Lleva' : 'Cerró en'} ${pct(w.close)}${w.ronin === null ? '' : `: ronin ${pct(w.ronin)} · otros ${pct(w.others!)}`}\n${w.cur ? `Proyección: ${pct(Math.min(c.week!.projection.close, 1))}` : `Sin usar: ${pct(w.unused)}`}${w.limitHits ? `\nTopó el límite ${w.limitHits} ${w.limitHits === 1 ? 'vez' : 'veces'}` : ''}`;
        return [
          <g key={`g${i}`} className="mt-hit" {...tip(text)}>
            <rect x={cx - 4} y={pad.t} width={bw + 8} height={H - pad.t - pad.b} fill="transparent" />
            <rect x={cx} y={y(1)} width={bw} height={y(0) - y(1)} rx="4" fill="var(--raise)" />
            {w.ronin === null ? (
              <rect x={cx} y={y(w.close)} width={bw} height={y(0) - y(w.close)} fill={ALL} opacity={op} />
            ) : (
              <>
                <rect x={cx} y={y(w.ronin)} width={bw} height={y(0) - y(w.ronin)} fill={RONIN} opacity={op} />
                <rect x={cx} y={y(w.close)} width={bw} height={Math.max(0, y(w.ronin) - y(w.close) - 2)} fill={OTHERS} opacity={op} />
              </>
            )}
            {i >= weeks.length - 2 ? (
              <text x={cx + bw / 2} y={y(w.close) - 4} textAnchor="middle" className="mt-v">
                {pct(w.close)}
              </text>
            ) : null}
          </g>,
          <text key={`x${i}`} x={cx + bw / 2} y={H - 8} textAnchor="middle">
            {w.label}
          </text>,
        ];
      })}
    </svg>
  );
}
