import { describe, expect, it, vi } from 'vitest';
import type { Release } from './releases.js';
import { checkReleases, knownReleases, versionView, watchReleases } from './watch.js';

const release = (version: string): Release => ({ version, publishedAt: '2026-12-26T10:00:00Z', url: '', news: [], fixes: 0, byHand: [] });
const KNOWN = { releases: ['v2026.12.27-1', 'v2026.12.26-1', 'v2026.12.24-1'].map(release), checkedAt: '2026-12-27T10:00:00Z', failed: false };

describe('whether there is a newer version', () => {
  it('has pending the ones after the one that runs', () => {
    expect(versionView('v2026.12.24-1', KNOWN).pending.map((r) => r.version)).toEqual(['v2026.12.27-1', 'v2026.12.26-1']);
    expect(versionView('v2026.12.27-1', KNOWN).pending).toEqual([]);
  });

  it.each([null, 'live-2026-12-24d'])('offers none to an image built on the machine (%s), but says which is the last', (running) => {
    const view = versionView(running, KNOWN);

    expect(view).toMatchObject({ installed: null, pending: [], latest: 'v2026.12.27-1' });
  });

  it('asks when it starts and every hour after, also when GitHub did not answer', async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => KNOWN.releases).mockRejectedValueOnce(new Error('sin red'));

    const stop = watchReleases(read);
    await vi.advanceTimersByTimeAsync(0);
    const atStart = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    stop();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    vi.useRealTimers();

    expect([atStart, read.mock.calls.length]).toEqual([1, 3]);
  });

  it('keeps what it knew when GitHub does not answer', async () => {
    await checkReleases(async () => KNOWN.releases);
    const { checkedAt } = knownReleases();

    await checkReleases(async () => {
      throw new Error('sin red');
    });

    expect(knownReleases()).toEqual({ releases: KNOWN.releases, checkedAt, failed: true });
  });
});
