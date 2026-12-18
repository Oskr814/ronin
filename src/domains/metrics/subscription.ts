import type { UsageMeasurement } from '@platform/claude/claude-usage.js';
import type { AccountPlan } from '@platform/claude/claude-plans.js';

// Métricas → Suscripción (#234): how much of each Claude account's quota
// gets used. Pure, like compute.ts: the view (subscription-view.ts) reads
// the files and hands them here.
//
// The quota comes from the measurements each `claude -p` run reports
// (claude-usage.ts, logs/usage/history/): the fraction used of the weekly
// window and of the 5-hour one, and when each resets. It counts everything
// the account does, ronin or not. A week closed when its resetsAt moved on;
// its close is the highest measurement in it (the use is cumulative).

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
// Two resetsAt this close are the same window: they can come back a little
// off from one run to the next.
const SAME_WEEK_MS = 2 * HOUR;
const SAME_WINDOW_MS = 10 * 60_000;
const PROJECTION_MS = 48 * HOUR;
const WEEKS_SHOWN = 8;
const WEEKS_AVERAGED = 4;
const HIGH_WINDOW = 0.9;

export interface SubscriptionInput {
  account: string;
  plan: AccountPlan;
  repos: string[];
  history: UsageMeasurement[];
  now: number;
}

interface Point {
  at: number;
  u: number;
}
interface Week {
  start: number;
  reset: number;
  points: Point[];
  fiveHour: Array<{ at: number; u: number; reset: number }>;
  limitHits: number[];
}

const t = (iso: string | undefined) => (iso ? Date.parse(iso) : NaN);
const round = (x: number, digits = 4) => Math.round(x * 10 ** digits) / 10 ** digits;

// The measurements grouped by weekly window, oldest first.
export function weeksOf(history: UsageMeasurement[]): Week[] {
  const weeks: Week[] = [];
  const limitHits: number[] = [];
  const sorted = [...history].sort((a, b) => t(a.at) - t(b.at));
  for (const m of sorted) {
    const at = t(m.at);
    if (!Number.isFinite(at)) continue;
    if (m.limitHit) {
      limitHits.push(at);
      continue;
    }
    if (!m.sevenDay) continue;
    const reset = t(m.sevenDay.resetsAt);
    if (!Number.isFinite(reset)) continue;
    let week = weeks.find((w) => Math.abs(w.reset - reset) <= SAME_WEEK_MS);
    if (!week) {
      week = { start: reset - WEEK, reset, points: [], fiveHour: [], limitHits: [] };
      weeks.push(week);
    }
    week.points.push({ at, u: m.sevenDay.utilization });
    if (m.fiveHour) week.fiveHour.push({ at, u: m.fiveHour.utilization, reset: t(m.fiveHour.resetsAt) });
  }
  // Each time the limit was hit, in the week whose window it falls in.
  for (const at of limitHits) weeks.find((w) => at >= w.start && at < w.reset)?.limitHits.push(at);

  return weeks.sort((a, b) => a.reset - b.reset);
}

// A week's use, measurement by measurement: from the window's start (at 0),
// only what rose. A measurement lower than the one before adds nothing.
function series(week: Week): Array<{ at: number; used: number }> {
  const out: Array<{ at: number; used: number }> = [];
  let used = 0;
  let prev = 0;
  for (const p of week.points) {
    used += Math.max(0, p.u - prev);
    if (p.u >= prev) prev = p.u;
    out.push({ at: p.at, used });
  }

  return out;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function computeSubscription(input: SubscriptionInput) {
  const { now, plan } = input;
  const weeks = weeksOf(input.history);
  const lastMeasuredAt = input.history.reduce<string | null>((last, m) => (!last || t(m.at) > t(last) ? m.at : last), null);

  const closed = weeks.filter((w) => w.reset <= now);
  const current = weeks.find((w) => w.reset > now && w.start <= now) ?? null;

  const weekly = closed.slice(-WEEKS_SHOWN).map((w) => {
    const close = Math.max(...w.points.map((p) => p.u));

    return {
      start: iso(w.start),
      resetsAt: iso(w.reset),
      close: round(close),
      unused: round(Math.max(0, 1 - close)),
      lastMeasuredAt: iso(w.points.at(-1)!.at),
      limitHits: w.limitHits.length,
    };
  });
  const averaged = weekly.slice(-WEEKS_AVERAGED);

  let week = null;
  if (current) {
    const last = current.points.at(-1)!;
    // The pace of the last 48 h, from the measurement closest before then
    // (or the window's start, at 0).
    const before = [...current.points].reverse().find((p) => p.at <= last.at - PROJECTION_MS) ?? { at: current.start, u: 0 };
    const rate = last.at > before.at ? Math.max(0, (last.u - before.u) / (last.at - before.at)) : 0;
    const projected = last.u + rate * (current.reset - last.at);
    const exhaustsAt = last.u >= 1 ? last.at : rate > 0 && projected >= 1 ? last.at + (1 - last.u) / rate : null;
    const fiveHour = new Map<number, number>();
    for (const f of current.fiveHour) {
      const key = [...fiveHour.keys()].find((k) => Math.abs(k - f.reset) <= SAME_WINDOW_MS) ?? f.reset;
      fiveHour.set(key, Math.max(fiveHour.get(key) ?? 0, f.u));
    }
    week = {
      start: iso(current.start),
      resetsAt: iso(current.reset),
      used: round(last.u),
      measuredAt: iso(last.at),
      series: series(current).map((p) => ({ at: iso(p.at), used: round(p.used) })),
      projection: { close: round(projected), exhaustsAt: exhaustsAt === null ? null : iso(exhaustsAt), ratePerDay: round(rate * DAY) },
      fiveHour: { windows: fiveHour.size, over90: [...fiveHour.values()].filter((u) => u >= HIGH_WINDOW).length, limitHits: current.limitHits.length },
    };
  }

  return {
    account: input.account,
    plan,
    repos: input.repos,
    lastMeasuredAt,
    week,
    weeks: weekly,
    utilization: averaged.length ? { average: round(averaged.reduce((sum, w) => sum + w.close, 0) / averaged.length), weeks: averaged.length } : null,
  };
}

export type Subscription = ReturnType<typeof computeSubscription>;
