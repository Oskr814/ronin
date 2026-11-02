import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordRateLimit, recordUsageLimitHit } from '../claude/claude-usage.js';
import {
  actionsQuotaKey,
  claudeQuota,
  claudeQuotaKey,
  githubApiQuotaKey,
  listQuotas,
  nextMonthStart,
  noticeOnce,
  quotaFor,
  recordActionsExhausted,
  recordQuota,
} from './quotas.js';

// The quota registry (#508), on the files (no DATABASE_URL).
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-quotas-'));
});

const INFO = {
  status: 'allowed',
  unifiedWindows: {
    five_hour: { utilization: 0.4, resetsAt: Date.parse('2026-10-16T05:00:00Z') / 1000 },
    seven_day: { utilization: 1, resetsAt: Date.parse('2026-10-20T10:00:00Z') / 1000 },
  },
};

describe('a Claude account', () => {
  it('is unknown until a run measures it, then available', async () => {
    const before = await quotaFor(claudeQuotaKey('northwind'));
    await recordRateLimit('/x/.claude-northwind', INFO, new Date('2026-10-16T01:00:00Z'));

    const after = await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-16T01:05:00Z'));

    expect(before).toMatchObject({ kind: 'claude', name: 'northwind', state: 'unknown' });
    expect(after).toMatchObject({ state: 'available', measuredAt: '2026-10-16T01:00:00.000Z', source: 'rate_limit_event' });
  });

  it('is exhausted until the window that ran out resets, then available on its own', async () => {
    await recordRateLimit('/x/.claude-northwind', INFO, new Date('2026-10-16T01:00:00Z'));
    await recordUsageLimitHit('/x/.claude-northwind', {}, new Date('2026-10-16T02:00:00Z'));

    const during = await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-18T00:00:00Z'));
    const after = await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-20T10:00:01Z'));

    expect(during).toMatchObject({ state: 'exhausted', resetAt: '2026-10-20T10:00:00.000Z', window: 'seven_day', source: 'claude-run' });
    expect(after.state).toBe('available');
  });

  it('reads a limit marked before #508, without its own reset, from its windows', () => {
    const usage = {
      account: 'a',
      claudeConfigDir: '',
      measuredAt: '2026-10-16T01:00:00Z',
      limitHitAt: '2026-10-16T02:00:00Z',
      fiveHour: { utilization: 1, resetsAt: '2026-10-16T05:00:00.000Z' },
    };

    const quota = claudeQuota(usage, new Date('2026-10-16T03:00:00Z'));

    expect(quota).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T05:00:00.000Z', window: 'five_hour' });
  });

  it('says when its reset is a guess', async () => {
    await recordUsageLimitHit('/x/.claude-a', {}, new Date('2026-10-16T02:00:00Z'));

    const quota = await quotaFor(claudeQuotaKey('a'), new Date('2026-10-16T02:30:00Z'));

    expect(quota).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T03:00:00.000Z', resetEstimated: true });
  });
});

describe('the GitHub API and Actions', () => {
  it('keeps what was last seen, and an exhausted one expires when its reset passes', async () => {
    const resource = githubApiQuotaKey('Ronin');
    await recordQuota({
      resource,
      state: 'exhausted',
      source: 'headers',
      measuredAt: '2026-10-16T02:00:00.000Z',
      resetAt: '2026-10-16T02:40:00.000Z',
      remaining: 0,
      limit: 5000,
    });

    const during = await quotaFor(resource, new Date('2026-10-16T02:10:00Z'));
    const after = await quotaFor(resource, new Date('2026-10-16T02:41:00Z'));

    expect(during).toEqual({
      resource: 'github-api:ronin',
      kind: 'github-api',
      name: 'ronin',
      state: 'exhausted',
      resetAt: '2026-10-16T02:40:00.000Z',
      source: 'headers',
      measuredAt: '2026-10-16T02:00:00.000Z',
      remaining: 0,
      limit: 5000,
    });
    expect(after).toMatchObject({ state: 'available' });
    expect(after).not.toHaveProperty('resetAt');
  });

  it('puts a repo out of Actions minutes until the 1st of next month', async () => {
    await recordActionsExhausted('Acme/App', { hostedBy: 'ronin' }, new Date('2026-10-25T12:00:00Z'));

    const quota = await quotaFor(actionsQuotaKey('acme/app'), new Date('2026-10-31T23:59:00Z'));
    const nextMonth = await quotaFor(actionsQuotaKey('acme/app'), new Date('2026-11-01T00:00:00Z'));

    expect(quota).toMatchObject({
      kind: 'actions',
      name: 'acme/app',
      state: 'exhausted',
      resetAt: '2026-11-01T00:00:00.000Z',
      hostedBy: 'ronin',
      source: 'ci',
    });
    expect(nextMonth.state).toBe('available');
    expect(nextMonthStart(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
  });

  it('is unknown when nothing was seen', async () => {
    expect(await quotaFor(actionsQuotaKey('acme/otra'))).toMatchObject({ state: 'unknown', source: 'none' });
  });
});

describe('listQuotas', () => {
  it('gives the Claude accounts, then the GitHub API, then Actions', async () => {
    await recordActionsExhausted('acme/app', {}, new Date('2026-10-25T12:00:00Z'));
    await recordQuota({
      resource: githubApiQuotaKey('ronin'),
      state: 'available',
      source: 'headers',
      measuredAt: '2026-10-25T12:00:00.000Z',
      remaining: 4000,
      limit: 5000,
    });
    await recordRateLimit('/x/.claude-northwind', INFO, new Date('2026-10-25T12:00:00Z'));

    const quotas = await listQuotas(new Date('2026-10-25T12:10:00Z'));

    expect(quotas.map((q) => [q.resource, q.state])).toEqual([
      ['claude:northwind', 'available'],
      ['github-api:ronin', 'available'],
      ['actions:acme/app', 'exhausted'],
    ]);
  });
});

// #508: what waits is said once per reset, not on every pass.
describe('noticeOnce', () => {
  it('says yes once per key and reset, again for a new reset, and never lists a notice as a quota', async () => {
    const now = new Date('2026-10-16T02:00:00Z');

    const first = await noticeOnce('claude:a', '2026-10-16T05:00:00.000Z', now);
    const again = await noticeOnce('claude:a', '2026-10-16T05:00:00.000Z', now);
    const other = await noticeOnce('claude:a', '2026-10-16T06:00:00.000Z', now);
    const afterReset = await noticeOnce('claude:a', '2026-10-16T06:00:00.000Z', new Date('2026-10-16T06:00:01Z'));

    expect([first, again, other, afterReset]).toEqual([true, false, true, true]);
    expect(await listQuotas(now)).toEqual([]);
  });
});
