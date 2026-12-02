import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config/config.js';
import { quotaFor } from '../quotas/quotas.js';
import { githubApiQuotaKey } from '../integrations/github/quota.js';
import { forgetRateLimitMeasures, noteGhRateLimit, noteRateLimit, readRateLimit } from './rate-limit.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

// The GitHub API's rate limit into the quota registry (#508).
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-rate-'));
  forgetRateLimitMeasures();
});

const now = new Date('2026-10-16T02:00:00Z');
const resource = () => githubApiQuotaKey(config.githubLogin);
const headers = (h: Record<string, string>) => new Headers(h);
const RESET = String(Date.parse('2026-10-16T02:40:00Z') / 1000);

describe('readRateLimit', () => {
  it('reads what is left, the limit and the reset', () => {
    const reading = readRateLimit(headers({ 'x-ratelimit-remaining': '4321', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': RESET }), 200, now);

    expect(reading).toEqual({ exhausted: false, remaining: 4321, limit: 5000, resetAt: '2026-10-16T02:40:00.000Z' });
  });

  it('is exhausted with nothing left, or refused with Retry-After, which wins as the reset', () => {
    const primary = readRateLimit(headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': RESET }), 403, now);
    const secondary = readRateLimit(headers({ 'x-ratelimit-remaining': '120', 'x-ratelimit-reset': RESET, 'retry-after': '60' }), 403, now);

    expect(primary).toMatchObject({ exhausted: true, remaining: 0, resetAt: '2026-10-16T02:40:00.000Z' });
    expect(secondary).toMatchObject({ exhausted: true, resetAt: '2026-10-16T02:01:00.000Z' });
  });

  it('is nothing without the headers, or for a limit nothing waits on (search)', () => {
    expect(readRateLimit(headers({}), 200, now)).toBeNull();
    expect(readRateLimit(headers({ 'x-ratelimit-resource': 'search', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': RESET }), 403, now)).toBeNull();
    expect(readRateLimit(undefined, 200, now)).toBeNull();
  });
});

describe('noteRateLimit', () => {
  it("records a limit of ronin's token at once, with its reset", async () => {
    await noteRateLimit(config.githubToken, { exhausted: true, remaining: 0, limit: 5000, resetAt: '2026-10-16T02:40:00.000Z' }, 'headers', now);

    const quota = await quotaFor(resource(), now);

    expect(quota).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T02:40:00.000Z', remaining: 0, limit: 5000, source: 'headers' });
  });

  it("leaves a person's token out", async () => {
    await noteRateLimit('a-person-token', { exhausted: true, remaining: 0 }, 'headers', now);

    expect((await quotaFor(resource(), now)).state).toBe('unknown');
  });

  it('writes a measurement at most every 5 minutes, but at once after a limit', async () => {
    const later = (min: number) => new Date(now.getTime() + min * 60_000);
    await noteRateLimit(config.githubToken, { exhausted: false, remaining: 4000 }, 'headers', now);
    await noteRateLimit(config.githubToken, { exhausted: false, remaining: 3900 }, 'headers', later(1));
    const throttled = await quotaFor(resource(), later(1));

    await noteRateLimit(config.githubToken, { exhausted: true, remaining: 0, resetAt: later(30).toISOString() }, 'headers', later(2));
    await noteRateLimit(config.githubToken, { exhausted: false, remaining: 4999 }, 'headers', later(3));
    const cleared = await quotaFor(resource(), later(3));

    expect(throttled).toMatchObject({ state: 'available', remaining: 4000 });
    expect(cleared).toMatchObject({ state: 'available', remaining: 4999 });
  });

  it("guesses 15 minutes from gh's own words, which carry no headers", async () => {
    await noteGhRateLimit(config.githubToken, new Error('Command failed: gh pr list\nGraphQL: API rate limit already exceeded for user ID 1.'), now);

    const quota = await quotaFor(resource(), now);

    expect(quota).toMatchObject({ state: 'exhausted', resetAt: '2026-10-16T02:15:00.000Z', resetEstimated: true, source: 'gh' });
  });
});
