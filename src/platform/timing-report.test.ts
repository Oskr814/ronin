import { describe, it, expect } from 'vitest';
import { averageOps, ms, overBudget, summarizeRoutes, summarizeTicks, tickMetricsOf, type TickMetric } from './timing-report.js';
import type { RouteWindow } from './timing.js';

const window = (over: Partial<RouteWindow>): RouteWindow => ({
  from: '',
  to: '',
  listener: 'tablero',
  method: 'GET',
  route: '/api/snapshot',
  count: 0,
  errors: 0,
  totalMs: 0,
  maxMs: 0,
  buckets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  githubMs: 0,
  githubCount: 0,
  ...over,
});

describe('the timings report', () => {
  it('adds the windows of each route up, the heaviest first', () => {
    const [snapshot, me] = summarizeRoutes([
      window({ count: 2, totalMs: 300, maxMs: 200, buckets: [0, 0, 1, 1, 0, 0, 0, 0, 0, 0], githubMs: 100, githubCount: 4 }),
      window({ count: 2, totalMs: 500, maxMs: 450, errors: 1, buckets: [0, 0, 0, 1, 1, 0, 0, 0, 0, 0] }),
      window({ listener: 'público', route: '/api/portal/me', count: 10, totalMs: 50, maxMs: 9, buckets: [10, 0, 0, 0, 0, 0, 0, 0, 0, 0] }),
    ]);
    expect(snapshot).toMatchObject({ route: '/api/snapshot', count: 4, errors: 1, avgMs: 200, p50: 250, p90: 500, maxMs: 450, githubMs: 25, githubCalls: 1 });
    expect(me).toMatchObject({ route: '/api/portal/me', count: 10, p99: 25 });
  });

  it('reads the tick_complete lines of the tick log, old and new, and sums them up by repo', () => {
    const log = [
      '[2026-10-19T00:00:00.000Z] INFO tick start (commit abc, repo acme/app)',
      '{"event":"tick_complete","ts":"x","durationMs":30000,"repo":"acme/app"}',
      '{"event":"tick_complete","ts":"x","durationMs":40000,"repo":"acme/app","steps":{"assign":2000,"sweeps":9000},"discoveryMs":12000,"discovery":{"ingest":9000,"issues":2000},"jobsMs":3000,"githubMs":25000,"githubCalls":80,"trackerMs":8000,"trackerCalls":6}',
      '{"event":"event_complete","ts":"x","durationMs":1,"repo":"acme/app"}',
      '{"event":"tick_complete", roto',
    ].join('\n');
    const metrics = tickMetricsOf(log);
    expect(metrics).toHaveLength(2);
    expect(summarizeTicks(metrics)).toEqual([
      {
        repo: 'acme/app',
        ticks: 2,
        p50: 40000,
        p90: 40000,
        max: 40000,
        steps: { assign: 2000, sweeps: 9000 },
        discoveryMs: 12000,
        discovery: { ingest: 9000, issues: 2000 },
        jobsMs: 3000,
        githubMs: 25000,
        githubCalls: 80,
        trackerMs: 8000,
        trackerCalls: 6,
        githubOps: [],
      },
    ]);
  });

  it('reads a tick_complete whose operation the logger broke, like mintReadToken (#370)', () => {
    const broken =
      '{"event":"tick_complete","ts":"x","durationMs":16000,"repo":"acme/app","githubOps":{"mintReadToken":[redacted]"ms":611,"count":2},"getIssueBody":{"ms":5,"count":1}}}';
    const [metric] = tickMetricsOf(broken);
    expect(metric.githubOps).toEqual({ mintReadToken: { ms: 611, count: 2 }, getIssueBody: { ms: 5, count: 1 } });
  });

  it('writes durations the way people read them', () => {
    expect([ms(null), ms(12.4), ms(2500), ms(Infinity)]).toEqual(['—', '12 ms', '2.5 s', '>10 s']);
  });
});

describe('the timings report, GitHub by operation (#370)', () => {
  it('averages each operation over the requests or ticks, the heaviest first', () => {
    expect(averageOps([{ listX: { ms: 300, count: 2 }, getY: { ms: 100, count: 1 } }, { listX: { ms: 100, count: 2 } }, undefined], 2)).toEqual([
      { name: 'listX', ms: 200, calls: 2 },
      { name: 'getY', ms: 50, calls: 0.5 },
    ]);
  });

  it('per route, per request', () => {
    const [detail] = summarizeRoutes([window({ route: '/api/items/:id/detail', count: 4, totalMs: 800, githubOps: { getDiscussion: { ms: 400, count: 4 } } })]);
    expect(detail.githubOps).toEqual([{ name: 'getDiscussion', ms: 100, calls: 1 }]);
  });

  it('per tick, only over the ticks that measured them', () => {
    const [repo] = summarizeTicks([
      { repo: 'acme/tienda', durationMs: 30_000 },
      { repo: 'acme/tienda', durationMs: 30_000, githubOps: { listAllOpenRoninPrs: { ms: 4000, count: 2 } } },
      { repo: 'acme/tienda', durationMs: 30_000, githubOps: { listAllOpenRoninPrs: { ms: 2000, count: 2 } } },
    ]);
    expect(repo.githubOps).toEqual([{ name: 'listAllOpenRoninPrs', ms: 3000, calls: 2 }]);
  });
});

// #504: the tick's target, ≤ 15 s and ≤ 20 calls at the median of a repo's last 6 ticks without agents.
describe('overBudget', () => {
  const ticks = (repo: string, durations: number[], extra: Partial<TickMetric> = {}): TickMetric[] =>
    durations.map((durationMs) => ({ repo, durationMs, agentRuns: 0, githubCalls: 13, ...extra }));

  it('judges a repo on its last 6 ticks, so an old slow stretch no longer counts', () => {
    const metrics = [...ticks('acme/tienda', [43_000, 44_000, 45_000]), ...ticks('acme/tienda', [7_000, 8_000, 7_500, 9_000, 7_000, 40_000])];

    const slow = overBudget(metrics);

    expect(slow).toEqual([]);
  });

  it('says a repo is slow by its median time or by its calls to GitHub', () => {
    const metrics = [
      ...ticks('acme/lenta', [10_000, 40_000, 41_000, 42_000, 43_000, 9_000]),
      ...ticks('acme/llamadas', [7_000, 7_000, 7_000, 7_000, 7_000, 7_000], { githubCalls: 31 }),
    ];

    const slow = overBudget(metrics);

    expect(slow).toEqual([
      { repo: 'acme/lenta', ticks: 6, p50Ms: 41_000, githubCalls: 13, budget: { ms: 15_000, githubCalls: 20 } },
      { repo: 'acme/llamadas', ticks: 6, p50Ms: 7_000, githubCalls: 31, budget: { ms: 15_000, githubCalls: 20 } },
    ]);
  });

  it('leaves out the ticks that ran agents, and a repo without 6 ticks to judge', () => {
    const metrics = [
      ...ticks('acme/tienda', [7_000, 7_000, 7_000, 7_000, 7_000, 7_000]),
      ...ticks('acme/tienda', [300_000, 300_000, 300_000, 300_000], { agentRuns: 1 }),
      ...ticks('acme/nueva', [40_000, 40_000, 40_000, 40_000, 40_000]),
    ];

    const slow = overBudget(metrics);

    expect(slow).toEqual([]);
  });
});
