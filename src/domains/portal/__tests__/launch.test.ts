import { describe, expect, it } from 'vitest';
import { trackerQuotaOut, TRACKER_RETRY_MS } from '../launch.js';
import type { PortalRequest } from '../requests.js';

const NOW = Date.parse('2026-11-23T15:00:00Z');
const requestWith = (events: PortalRequest['events']) => ({ events }) as PortalRequest;
const failed = (at: number, code?: string) => ({
  kind: 'failed' as const,
  step: 'worker' as const,
  error: 'Linear',
  at: new Date(at).toISOString(),
  ...(code ? { code } : {}),
});

describe('trackerQuotaOut', () => {
  it("waits an hour after the tracker's quota ran out", () => {
    expect(trackerQuotaOut(requestWith([failed(NOW - 60_000, 'quota_exhausted')]), NOW)).toBe(true);
    expect(trackerQuotaOut(requestWith([failed(NOW - TRACKER_RETRY_MS - 1, 'quota_exhausted')]), NOW)).toBe(false);
  });

  it('tries again at once after any other failure, or something newer', () => {
    expect(trackerQuotaOut(requestWith([failed(NOW - 60_000, 'transient')]), NOW)).toBe(false);
    expect(trackerQuotaOut(requestWith([failed(NOW - 60_000)]), NOW)).toBe(false);
    expect(
      trackerQuotaOut(requestWith([failed(NOW - 60_000, 'quota_exhausted'), { kind: 'worker', by: 'tick', pid: 1, at: new Date(NOW).toISOString() }]), NOW),
    ).toBe(false);
  });
});
