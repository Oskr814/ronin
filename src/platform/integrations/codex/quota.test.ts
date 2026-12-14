import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexRateLimitsOf, codexUsageRecord, mergeSparse, readSessionRateLimits } from './quota.js';

// What codex measures of an account (#1004): its windows, from a run's
// session or the app-server, into the quota registry.

const NOW = new Date('2026-12-14T12:00:00Z');
const at = (hours: number) => Math.floor(NOW.getTime() / 1000) + hours * 3600;
const iso = (hours: number) => new Date(at(hours) * 1000).toISOString();

describe('codexRateLimitsOf', () => {
  it("reads the session's spelling and the app-server's alike", () => {
    // Arrange
    const session = { limit_id: 'codex', primary: { used_percent: 42, window_minutes: 300, resets_at: at(1) }, secondary: null, plan_type: 'plus' };
    const server = { limitId: 'codex', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: at(1) }, secondary: null, planType: 'plus' };

    // Act
    const fromSession = codexRateLimitsOf(session);
    const fromServer = codexRateLimitsOf(server);

    // Assert
    expect(fromSession).toEqual({ windows: [{ utilization: 0.42, minutes: 300, resetsAt: iso(1) }], plan: 'plus' });
    expect(fromServer).toEqual(fromSession);
  });

  it("leaves out another limit's snapshot and one without windows", () => {
    // Arrange
    const model = { limit_id: 'codex_other', primary: { used_percent: 10, window_minutes: 300, resets_at: at(1) } };
    const empty = { limit_id: 'codex', primary: null, secondary: null };

    // Act
    const results = [codexRateLimitsOf(model), codexRateLimitsOf(empty), codexRateLimitsOf(null)];

    // Assert
    expect(results).toEqual([null, null, null]);
  });
});

describe('codexUsageRecord', () => {
  it('available while no window is full', () => {
    // Arrange
    const limits = { windows: [{ utilization: 0.5, minutes: 43_200, resetsAt: iso(24) }], plan: 'free' };

    // Act
    const record = codexUsageRecord('equipo', limits, 'codex-run', NOW);

    // Assert
    expect(record).toMatchObject({ resource: 'codex:equipo', state: 'available', windows: limits.windows, plan: 'free' });
  });

  it('out until the full window resets', () => {
    // Arrange
    const limits = {
      windows: [
        { utilization: 1, minutes: 300, resetsAt: iso(2) },
        { utilization: 0.4, minutes: 10_080, resetsAt: iso(48) },
      ],
    };

    // Act
    const record = codexUsageRecord('equipo', limits, 'codex-run', NOW);

    // Assert
    expect(record).toMatchObject({ state: 'exhausted', resetAt: iso(2) });
  });

  it('reached without a reset: out until ronin tries again', () => {
    // Arrange
    const limits = { windows: [], reached: 'rate_limit_reached' };

    // Act
    const record = codexUsageRecord('equipo', limits, 'codex-run', NOW);

    // Assert
    expect(record).toMatchObject({ state: 'exhausted', resetEstimated: true, resetAt: iso(1) });
  });
});

describe('mergeSparse', () => {
  it("keeps the windows an update leaves out while they haven't reset", () => {
    // Arrange
    const week = { utilization: 0.3, minutes: 10_080, resetsAt: iso(48) };
    const gone = { utilization: 0.9, minutes: 60, resetsAt: iso(-1) };
    const update = { windows: [{ utilization: 0.2, minutes: 300, resetsAt: iso(3) }] };

    // Act
    const merged = mergeSparse(update, { windows: [{ utilization: 0.1, minutes: 300, resetsAt: iso(3) }, week, gone], plan: 'pro' }, NOW);

    // Assert
    expect(merged).toEqual({ windows: [update.windows[0], week], plan: 'pro' });
  });
});

describe('readSessionRateLimits', () => {
  it("reads the session's last measurement", async () => {
    // Arrange
    const home = mkdtempSync(join(tmpdir(), 'ronin-codex-quota-'));
    const dir = join(home, 'sessions', '2026', '12', '14');
    mkdirSync(dir, { recursive: true });
    const tokenCount = (used: number) =>
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: used, window_minutes: 300, resets_at: at(1) } } },
      });
    writeFileSync(
      join(dir, 'rollout-2026-12-14T12-00-00-abc.jsonl'),
      [tokenCount(10), JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }), tokenCount(12), ''].join('\n'),
    );

    // Act
    const limits = await readSessionRateLimits(home, 'abc');
    const missing = await readSessionRateLimits(home, 'otra');

    // Assert
    expect(limits?.windows[0]?.utilization).toBe(0.12);
    expect(missing).toBeNull();
  });
});
