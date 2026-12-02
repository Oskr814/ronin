import { describe, it, expect } from 'vitest';
import { useTestDb } from '../db/use-test-db.js';
import { accountName, accountUsage, limitResetOf, rateLimitHint, recordRateLimit, recordUsageLimitHit, usageHistory } from './claude-usage.js';

// Each account's usage and its history, in the database (#235, stage 3.5; only there since #831).
useTestDb(['claude_usage', 'claude_usage_history', 'quotas']);

// The shape claude -p sends (seen on 2026-10-16).
const INFO = {
  status: 'allowed',
  resetsAt: 1792116600,
  rateLimitType: 'five_hour',
  unifiedWindows: {
    five_hour: { utilization: 0.4, resetsAt: 1792116600 },
    seven_day: { utilization: 0.17, resetsAt: 1792544400 },
  },
};

describe('accountName', () => {
  it('names the account after its config dir', async () => {
    expect(accountName('/home/link/.claude-northwind')).toBe('northwind');
    expect(accountName('/home/link/.claude-contoso/')).toBe('contoso');
  });

  it("is 'default' for Claude Code's own config", async () => {
    expect(accountName('')).toBe('default');
    expect(accountName('/home/link/.claude')).toBe('default');
  });
});

describe('recordRateLimit', () => {
  it("keeps the account's 5-hour and weekly windows, with when they were measured", async () => {
    await recordRateLimit('/home/link/.claude-northwind', INFO, new Date('2026-10-16T01:40:00Z'));
    expect(await accountUsage('northwind')).toEqual({
      account: 'northwind',
      claudeConfigDir: '/home/link/.claude-northwind',
      measuredAt: '2026-10-16T01:40:00.000Z',
      status: 'allowed',
      fiveHour: { utilization: 0.4, resetsAt: new Date(1792116600 * 1000).toISOString() },
      sevenDay: { utilization: 0.17, resetsAt: new Date(1792544400 * 1000).toISOString() },
    });
  });

  it('skips a window that does not come with the event', async () => {
    await recordRateLimit('/x/.claude-a', { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1792116600 } } });
    const usage = await accountUsage('a');
    expect(usage?.fiveHour?.utilization).toBe(0.1);
    expect(usage).not.toHaveProperty('sevenDay');
  });

  it('never throws on an event it does not understand', async () => {
    await expect(recordRateLimit('/x/.claude-a', undefined)).resolves.toBeUndefined();
    expect(await accountUsage('a')).toMatchObject({ account: 'a' });
  });
});

describe('a rejected rate_limit_event', () => {
  const at = new Date('2026-10-16T01:40:00Z');
  const rejected = { ...INFO, status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1792544400 };

  it('marks the account out of quota until the window it names resets', async () => {
    await recordRateLimit('/x/.claude-a', rejected, at);

    expect(await accountUsage('a')).toMatchObject({
      status: 'rejected',
      limitHitAt: at.toISOString(),
      limitResetAt: new Date(1792544400 * 1000).toISOString(),
      limitWindow: 'seven_day',
    });
  });

  it('leaves the account alone while it may go on with extra usage', async () => {
    await recordRateLimit('/x/.claude-a', { ...rejected, overageStatus: 'allowed' }, at);

    expect(await accountUsage('a')).not.toHaveProperty('limitHitAt');
    expect(rateLimitHint({ ...rejected, overageStatus: 'allowed' })).toBeNull();
  });

  it('is a hint for the run with the window, the reset and the windows', async () => {
    const hint = rateLimitHint(rejected);

    expect(hint).toMatchObject({ window: 'seven_day', resetAt: new Date(1792544400 * 1000).toISOString(), fiveHour: { utilization: 0.4 } });
    expect(rateLimitHint(INFO)).toBeNull();
  });
});

describe('limitResetOf', () => {
  const now = new Date('2026-10-16T02:00:00Z');
  const usage = {
    fiveHour: { utilization: 0.62, resetsAt: '2026-10-16T05:00:00.000Z' },
    sevenDay: { utilization: 1, resetsAt: '2026-10-20T10:00:00.000Z' },
  };

  it('takes the reset it was given', async () => {
    const reset = limitResetOf(usage, { resetAt: '2026-10-16T03:30:00.000Z', window: 'five_hour' }, now);

    expect(reset).toEqual({ resetAt: '2026-10-16T03:30:00.000Z', window: 'five_hour' });
  });

  it('takes the reset of the window the notice named', async () => {
    expect(limitResetOf(usage, { window: 'five_hour' }, now)).toEqual({ resetAt: '2026-10-16T05:00:00.000Z', window: 'five_hour' });
    expect(limitResetOf(usage, { window: 'seven_day' }, now)).toEqual({ resetAt: '2026-10-20T10:00:00.000Z', window: 'seven_day' });
  });

  it('without a name, takes the fullest window: the week, not always the 5 hours', async () => {
    expect(limitResetOf(usage, {}, now)).toEqual({ resetAt: '2026-10-20T10:00:00.000Z', window: 'seven_day' });
  });

  it("prefers the run's own windows to the stored ones", async () => {
    const reset = limitResetOf(
      usage,
      { fiveHour: { utilization: 1, resetsAt: '2026-10-16T06:00:00.000Z' }, sevenDay: { utilization: 0.3, resetsAt: '2026-10-20T10:00:00.000Z' } },
      now,
    );

    expect(reset).toEqual({ resetAt: '2026-10-16T06:00:00.000Z', window: 'five_hour' });
  });

  it('never takes a window that already reset, and guesses an hour without any', async () => {
    const old = { fiveHour: { utilization: 1, resetsAt: '2026-10-16T01:00:00.000Z' } };

    expect(limitResetOf(old, {}, now)).toEqual({ resetAt: '2026-10-16T03:00:00.000Z', estimated: true });
    expect(limitResetOf(null, { window: 'seven_day' }, now)).toEqual({ resetAt: '2026-10-16T03:00:00.000Z', window: 'seven_day', estimated: true });
  });
});

describe('recordUsageLimitHit', () => {
  it('keeps until when, from the window that ran out, and says it', async () => {
    await recordRateLimit(
      '/x/.claude-a',
      { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1792116600 }, seven_day: { utilization: 0.99, resetsAt: 1792544400 } } },
      new Date('2026-10-16T01:40:00Z'),
    );

    const reset = await recordUsageLimitHit('/x/.claude-a', {}, new Date('2026-10-16T02:00:00Z'));

    expect(reset).toEqual({ resetAt: new Date(1792544400 * 1000).toISOString(), window: 'seven_day' });
    expect(await accountUsage('a')).toMatchObject({ limitResetAt: reset.resetAt, limitWindow: 'seven_day' });
  });

  it('marks the account out of quota, keeping its last windows', async () => {
    await recordRateLimit('/x/.claude-a', INFO, new Date('2026-10-16T01:40:00Z'));
    await recordUsageLimitHit('/x/.claude-a', {}, new Date('2026-10-16T02:00:00Z'));
    expect(await accountUsage('a')).toMatchObject({ limitHitAt: '2026-10-16T02:00:00.000Z', fiveHour: { utilization: 0.4 } });
  });

  it('is cleared by the next measurement', async () => {
    await recordUsageLimitHit('/x/.claude-a');
    await recordRateLimit('/x/.claude-a', INFO);
    expect(await accountUsage('a')).not.toHaveProperty('limitHitAt');
  });
});

describe('the usage history', () => {
  it('keeps every measurement and every limit hit, oldest first', async () => {
    await recordRateLimit('/x/.claude-a', INFO, new Date('2026-10-16T01:40:00Z'));
    await recordUsageLimitHit('/x/.claude-a', {}, new Date('2026-10-16T02:00:00Z'));
    await recordRateLimit(
      '/x/.claude-a',
      { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.2, resetsAt: 1792544400 } } },
      new Date('2026-10-16T03:00:00Z'),
    );
    expect(await usageHistory('a')).toEqual([
      {
        at: '2026-10-16T01:40:00.000Z',
        status: 'allowed',
        fiveHour: { utilization: 0.4, resetsAt: new Date(1792116600 * 1000).toISOString() },
        sevenDay: { utilization: 0.17, resetsAt: new Date(1792544400 * 1000).toISOString() },
      },
      { at: '2026-10-16T02:00:00.000Z', limitHit: true },
      { at: '2026-10-16T03:00:00.000Z', status: 'allowed', sevenDay: { utilization: 0.2, resetsAt: new Date(1792544400 * 1000).toISOString() } },
    ]);
  });

  it('leaves out an event without windows', async () => {
    await recordRateLimit('/x/.claude-a', { status: 'allowed' });
    expect(await usageHistory('a')).toEqual([]);
    await recordRateLimit('/x/.claude-a', INFO, new Date('2026-10-16T01:40:00Z'));
    expect(await usageHistory('a')).toHaveLength(1);
    expect(await usageHistory('nadie')).toEqual([]);
  });
});
