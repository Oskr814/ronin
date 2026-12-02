import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordRateLimit, recordUsageLimitHit } from '@platform/claude/claude-usage.js';
import { quotaFor } from '@platform/quotas/quotas.js';
import { claudeQuotaKey, claudeQuotaRecord } from './quota.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

// A Claude account's quota in the registry (#508), on the files (no DATABASE_URL).
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-claude-quota-'));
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

  it('is exhausted when claude says rejected, with the reset it gives', async () => {
    const rejected = { ...INFO, status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse('2026-10-16T05:00:00Z') / 1000 };

    await recordRateLimit('/x/.claude-northwind', rejected, new Date('2026-10-16T01:00:00Z'));

    const quota = await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-16T02:00:00Z'));
    expect(quota).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T05:00:00.000Z', window: 'five_hour', source: 'rate_limit_event' });
  });

  it('is available again with the next measurement that is not rejected', async () => {
    await recordUsageLimitHit('/x/.claude-northwind', {}, new Date('2026-10-16T02:00:00Z'));

    await recordRateLimit('/x/.claude-northwind', INFO, new Date('2026-10-16T02:10:00Z'));

    expect(await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-16T02:20:00Z'))).toMatchObject({ state: 'available' });
  });

  it('says when its reset is a guess', async () => {
    await recordUsageLimitHit('/x/.claude-a', {}, new Date('2026-10-16T02:00:00Z'));

    const quota = await quotaFor(claudeQuotaKey('a'), new Date('2026-10-16T02:30:00Z'));

    expect(quota).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T03:00:00.000Z', resetEstimated: true });
  });
});

describe('claudeQuotaRecord', () => {
  it('is available for a limit without its own reset, written before #508', () => {
    const usage = { account: 'a', claudeConfigDir: '', measuredAt: '2026-10-16T01:00:00Z', limitHitAt: '2026-10-16T02:00:00Z' };

    const record = claudeQuotaRecord(usage);

    expect(record).toEqual({ resource: 'claude:a', state: 'available', source: 'rate_limit_event', measuredAt: '2026-10-16T01:00:00Z' });
  });
});
