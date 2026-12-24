import { describe, expect, it } from 'vitest';
import { apiQuotaView, githubApiQuotaKey } from './quota.js';

describe('the key', () => {
  it('is lowercase, like GitHub logins', () => {
    expect(githubApiQuotaKey('Ronin')).toBe('github-api:ronin');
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
