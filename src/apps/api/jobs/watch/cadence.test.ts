import { describe, expect, it } from 'vitest';
import { SLOW_MS, SOON_MS, VIEWED_MS, WORKING_EVERY_MS, nextLook, type Waiting } from './cadence.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MINUTE = 60_000;
const waiting = (over: Partial<Waiting> = {}): Waiting => ({ quiet: 0, viewed: null, checks: 'success', checksSince: null, typicalMs: null, ...over });

describe('when to ask again (#1293)', () => {
  it('is soon after something moved, and later each time nothing does, up to a few minutes', () => {
    const waits = [0, 1, 2, 3, 4, 5, 50].map((quiet) => nextLook(waiting({ quiet }), NOW));

    expect(waits).toEqual([SOON_MS, 30_000, 60_000, 120_000, 240_000, SLOW_MS, SLOW_MS]);
  });

  it('keeps the fast pace of what someone looks at', () => {
    const pace = (viewed: Waiting['viewed']) => nextLook(waiting({ quiet: 50, viewed }), NOW);

    expect([pace('page'), pace('list')]).toEqual([SOON_MS, VIEWED_MS]);
  });

  it("asks more often near when the repository's checks usually end", () => {
    // Arrange: checks that usually take 8 minutes, near their end from 6:24.
    const after = (minutes: number) => nextLook(waiting({ quiet: 9, checks: 'pending', checksSince: NOW - minutes * MINUTE, typicalMs: 8 * MINUTE }), NOW);

    // Act and assert
    expect([after(1), after(6), after(7), after(10), after(20)]).toEqual([60_000, 24_000, SOON_MS, SOON_MS, 60_000]);
  });

  it('never lets checks wait long when nobody knows how long they take', () => {
    expect(nextLook(waiting({ quiet: 50, checks: 'pending' }), NOW)).toBe(60_000);
  });

  it('asks seldom for what someone was working with, whatever its checks do', () => {
    const waits = (['success', 'pending'] as const).map((checks) => nextLook(waiting({ checks, viewed: 'working' }), NOW));

    expect(waits).toEqual([WORKING_EVERY_MS, WORKING_EVERY_MS]);
  });
});
