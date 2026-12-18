import { describe, it, expect } from 'vitest';
import type { UsageMeasurement } from '@platform/claude/claude-usage.js';
import type { AccountPlan } from '@platform/claude/claude-plans.js';
import { computeSubscription, weeksOf } from '../subscription.js';

const H = 3_600_000;
const D = 24 * H;
// The week in course resets on Wednesday the 21st; the one before on the 14th.
const RESET = Date.parse('2026-10-21T00:00:00Z');
const START = RESET - 7 * D;
const iso = (ms: number) => new Date(ms).toISOString();
const MAX5: AccountPlan = { id: 'max5', name: 'Max 5×', priceUsd: 100 };

const m = (at: number, week: number, opts: { reset?: number; five?: number; fiveReset?: number } = {}): UsageMeasurement => ({
  at: iso(at),
  sevenDay: { utilization: week, resetsAt: iso(opts.reset ?? RESET) },
  ...(opts.five !== undefined ? { fiveHour: { utilization: opts.five, resetsAt: iso(opts.fiveReset ?? at + 2 * H) } } : {}),
});

describe('weeksOf', () => {
  it('groups by weekly window, even with a resetsAt a little off, and puts each limit hit in its week', () => {
    // Act
    const weeks = weeksOf([
      m(START - 2 * D, 0.5, { reset: START }),
      m(START + D, 0.1),
      m(START + 2 * D, 0.2, { reset: RESET + 20 * 60_000 }),
      { at: iso(START + 3 * D), limitHit: true },
    ]);

    // Assert
    expect(weeks.map((w) => [iso(w.reset), w.points.length, w.limitHits.length])).toEqual([
      [iso(START), 1, 0],
      [iso(RESET), 2, 1],
    ]);
  });
});

describe('computeSubscription', () => {
  it('follows the use of the week in course, and projects the close at the pace of the last 48 h', () => {
    // Arrange: ten measurements, one every 12 h, 3 % more each time.
    const history = Array.from({ length: 10 }, (_, i) => m(START + (i + 1) * 12 * H, Math.round((i + 1) * 3) / 100));
    const now = START + 5 * D + H;

    // Act
    const out = computeSubscription({ account: 'acme', plan: MAX5, repos: ['acme/app'], history, now });

    // Assert
    const week = out.week!;
    expect(week.used).toBe(0.3);
    expect(week.series).toHaveLength(10);
    expect(week.series.at(-1)).toEqual({ at: iso(START + 5 * D), used: 0.3 });
    // From 0.18 (48 h before the last one) to 0.30, and two days left.
    expect(week.projection.ratePerDay).toBeCloseTo(0.06, 4);
    expect(week.projection.close).toBeCloseTo(0.42, 4);
    expect(week.projection.exhaustsAt).toBeNull();
    expect(out.lastMeasuredAt).toBe(iso(START + 5 * D));
  });

  it('counts only what rose: a lower measurement adds nothing', () => {
    // Arrange
    const history = [m(START + D, 0.2), m(START + 2 * D, 0.15), m(START + 3 * D, 0.3)];

    // Act
    const out = computeSubscription({ account: 'acme', plan: MAX5, repos: [], history, now: START + 3 * D });

    // Assert
    expect(out.week!.series.map((p) => p.used)).toEqual([0.2, 0.2, 0.3]);
  });

  it('says what day the quota runs out at this pace', () => {
    // Arrange
    const history = [m(START + D, 0.2), m(START + 3 * D, 0.6)];

    // Act
    const out = computeSubscription({ account: 'acme', plan: MAX5, repos: [], history, now: START + 3 * D });

    // Assert
    expect(out.week!.projection.exhaustsAt).toBe(iso(START + 5 * D));
  });

  it('closes each past week at its highest measurement, and averages the last four', () => {
    // Arrange
    const history: UsageMeasurement[] = [];
    const closes = [0.3, 0.5, 0.7, 0.9, 1];
    closes.forEach((close, i) => {
      const reset = RESET - (closes.length - i) * 7 * D;
      history.push(m(reset - 3 * D, close / 2, { reset }), m(reset - D, close, { reset }));
    });
    history.push({ at: iso(RESET - 7 * D - 2 * H), limitHit: true });

    // Act
    const out = computeSubscription({ account: 'acme', plan: MAX5, repos: [], history, now: RESET - 2 * D });

    // Assert
    expect(out.weeks.map((w) => [w.close, w.unused])).toEqual([
      [0.3, 0.7],
      [0.5, 0.5],
      [0.7, 0.3],
      [0.9, 0.1],
      [1, 0],
    ]);
    expect(out.weeks.at(-1)!.limitHits).toBe(1);
    expect(out.utilization).toEqual({ average: 0.775, weeks: 4 });
    expect(out.week).toBeNull();
  });

  it('counts the 5-hour windows of this week that went over 90 %', () => {
    // Arrange
    const w1 = START + D;
    const w2 = START + 2 * D;
    const history = [
      m(w1 - H, 0.1, { five: 0.5, fiveReset: w1 }),
      m(w1 - 1000, 0.15, { five: 0.95, fiveReset: w1 + 60_000 }),
      m(w2 - H, 0.2, { five: 0.4, fiveReset: w2 }),
    ];

    // Act
    const out = computeSubscription({ account: 'acme', plan: MAX5, repos: [], history, now: w2 });

    // Assert
    expect(out.week!.fiveHour).toEqual({ windows: 2, over90: 1, limitHits: 0 });
  });

  it('has nothing to show without measurements', () => {
    // Act
    const out = computeSubscription({ account: 'acme', plan: MAX5, repos: [], history: [], now: RESET });

    // Assert
    expect(out).toMatchObject({ lastMeasuredAt: null, week: null, weeks: [], utilization: null });
  });
});
