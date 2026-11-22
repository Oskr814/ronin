import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { recordRateLimit, recordUsageLimitHit } from '../claude/claude-usage.js';
import { claudeQuotaKey } from '../integrations/claude/quota.js';
import { actionsQuotaKey, githubApiQuotaKey, recordActionsExhausted } from '../integrations/github/quota.js';
import { listQuotas, noticeOnce, quotaFor, recordQuota } from './quotas.js';

// The quota registry in Postgres (#508), in the table quotas.
describe.skipIf(!TEST_DATABASE_URL)('the quota registry', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  beforeEach(async () => {
    setDb(db);
    await db.deleteFrom('quotas').execute();
    await db.deleteFrom('claude_usage').execute();
    await db.deleteFrom('claude_usage_history').execute();
  });

  const info = {
    status: 'allowed',
    unifiedWindows: {
      five_hour: { utilization: 1, resetsAt: Date.parse('2026-10-16T05:00:00Z') / 1000 },
      seven_day: { utilization: 0.3, resetsAt: Date.parse('2026-10-20T10:00:00Z') / 1000 },
    },
  };

  it('has a Claude account out until its 5-hour window resets, and back after', async () => {
    await recordRateLimit('/x/.claude-northwind', info, new Date('2026-10-16T01:00:00Z'));
    await recordUsageLimitHit('/x/.claude-northwind', {}, new Date('2026-10-16T02:00:00Z'));

    const during = await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-16T03:00:00Z'));
    const after = await quotaFor(claudeQuotaKey('northwind'), new Date('2026-10-16T05:00:01Z'));

    expect(during).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T05:00:00.000Z', window: 'five_hour' });
    expect(after.state).toBe('available');
  });

  it('keeps the last state of each other resource, replacing the one before', async () => {
    await recordQuota({
      resource: githubApiQuotaKey('ronin'),
      state: 'exhausted',
      source: 'headers',
      measuredAt: '2026-10-16T02:00:00.000Z',
      resetAt: '2026-10-16T02:40:00.000Z',
      remaining: 0,
    });
    await recordQuota({ resource: githubApiQuotaKey('ronin'), state: 'available', source: 'headers', measuredAt: '2026-10-16T02:45:00.000Z', remaining: 4999 });
    await recordActionsExhausted('acme/app', {}, new Date('2026-10-25T12:00:00Z'));

    const quotas = await listQuotas(new Date('2026-10-26T00:00:00Z'));

    expect(quotas.map((q) => [q.resource, q.state, q.remaining ?? q.resetAt])).toEqual([
      ['actions:acme/app', 'exhausted', '2026-11-01T00:00:00.000Z'],
      ['github-api:ronin', 'available', 4999],
    ]);
    expect(await quotaFor(actionsQuotaKey('acme/app'), new Date('2026-11-02T00:00:00Z'))).toMatchObject({ state: 'available' });
  });

  it('says a notice once per reset, and clears the expired ones', async () => {
    const now = new Date('2026-10-16T02:00:00Z');

    const first = await noticeOnce('claude:a', '2026-10-16T05:00:00.000Z', now);
    const again = await noticeOnce('claude:a', '2026-10-16T05:00:00.000Z', now);
    await noticeOnce('claude:b', '2026-10-16T07:00:00.000Z', new Date('2026-10-16T06:00:00Z'));

    expect([first, again]).toEqual([true, false]);
    expect((await db.selectFrom('quotas').select('resource').execute()).map((r) => r.resource)).toEqual(['notice:claude:b']);
    expect(await listQuotas(now)).toEqual([]);
  });
});
