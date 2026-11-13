import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quotaFor } from '@platform/quotas/quotas.js';
import { actionsQuotaKey, githubApiQuotaKey, nextMonthStart, recordActionsExhausted } from './quota.js';

// GitHub's quotas in the registry (#508), on the files (no DATABASE_URL).
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-github-quota-'));
});

describe('Actions minutes', () => {
  it('puts a repo out until the 1st of next month', async () => {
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
