import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quotaFor } from '@platform/quotas/quotas.js';
import { actionsQuotaKey, apiQuotaView, githubApiQuotaKey, nextMonthStart, recordActionsExhausted } from './quota.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

// GitHub's quotas in the registry (#508), on the files (no DATABASE_URL).
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-github-quota-'));
});

describe('Actions minutes', () => {
  it('puts a repo out until the 1st of next month', async () => {
    await recordActionsExhausted('Acme/App', new Date('2026-10-25T12:00:00Z'));

    const quota = await quotaFor(actionsQuotaKey('acme/app'), new Date('2026-10-31T23:59:00Z'));
    const nextMonth = await quotaFor(actionsQuotaKey('acme/app'), new Date('2026-11-01T00:00:00Z'));

    expect(quota).toMatchObject({
      kind: 'actions',
      name: 'acme/app',
      state: 'exhausted',
      resetAt: '2026-11-01T00:00:00.000Z',
      source: 'ci',
    });
    expect(nextMonth.state).toBe('available');
  });

  it('comes back on the 1st of next month, across a year', () => {
    expect(nextMonthStart(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('the keys', () => {
  it('are lowercase, like GitHub logins and repos', () => {
    expect([githubApiQuotaKey('Ronin'), actionsQuotaKey('Acme/App')]).toEqual(['github-api:ronin', 'actions:acme/app']);
  });
});

describe('the API quota of a connection', () => {
  const now = new Date('2026-11-13T12:00:00Z');

  it('uses the fuller of REST and GraphQL', () => {
    const readings = [
      { exhausted: false, remaining: 4000, limit: 5000 },
      { exhausted: false, remaining: 1000, limit: 5000 },
    ];

    const quota = apiQuotaView(readings, now);

    expect(quota).toEqual({ exhausted: false, used: 0.8, resetAt: null });
  });

  it('is out while one limit is, with its reset', () => {
    const readings = [
      { exhausted: false, remaining: 4000, limit: 5000 },
      { exhausted: true, remaining: 0, limit: 5000, resetAt: '2026-11-13T12:30:00.000Z' },
    ];

    const quota = apiQuotaView(readings, now);

    expect(quota).toEqual({ exhausted: true, used: 1, resetAt: new Date('2026-11-13T12:30:00Z') });
  });

  it('a limit whose reset has passed no longer counts', () => {
    const readings = [{ exhausted: true, remaining: 0, limit: 5000, resetAt: '2026-11-13T11:59:00.000Z' }];

    const quota = apiQuotaView(readings, now);

    expect(quota).toEqual({ exhausted: false, used: null, resetAt: null });
  });

  it('out without a reset says it does not know when it comes back', () => {
    const quota = apiQuotaView([{ exhausted: true }], now);

    expect(quota).toEqual({ exhausted: true, used: 1, resetAt: null });
  });
});
