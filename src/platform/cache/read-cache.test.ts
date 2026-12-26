import { describe, it, expect, vi } from 'vitest';

vi.mock('../logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { ReadCache } = await import('./read-cache.js');

const TTL = 60_000;
// The cache stamps its reads with the real clock: `now` goes from it.
const T = Date.now();
const newCache = () =>
  new ReadCache<{ v: number; error?: string }>({
    label: (k) => k,
    ttlMs: () => TTL,
    forgetMs: 30 * 60_000,
    failed: (previous, error) => ({ ...(previous ?? { v: -1 }), error }),
  });

// A read that answers when told to.
function reads() {
  const pending: Array<(v: number) => void> = [];
  const read = vi.fn(() => new Promise<{ v: number }>((resolve) => pending.push((v) => resolve({ v }))));
  return {
    read,
    answer: async (v: number) => {
      pending.shift()!(v);
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe("the dashboard's read cache (#368)", () => {
  it('waits only for the first read, then serves what it has while it reads again', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const first = cache.get('k', read, { now: T });
    await answer(1);
    expect(await first).toEqual({ v: 1 });
    expect(await cache.get('k', read, { now: T + 1000 })).toEqual({ v: 1 });
    expect(read).toHaveBeenCalledTimes(1);

    // Past the TTL, or a run changed it: the old read, right away, and a new one under way.
    expect(await cache.get('k', read, { now: T + 2 * TTL })).toEqual({ v: 1 });
    expect(read).toHaveBeenCalledTimes(2);
    await answer(2);
    expect(await cache.get('k', read, { now: T + 2 * TTL + 1 })).toEqual({ v: 2 });
  });

  it('waits for the first read only as long as asked, and serves it once it lands', async () => {
    // Arrange
    const cache = newCache();
    const { read, answer } = reads();
    const first = { waitMs: 5, meanwhile: () => ({ v: 0 }) };

    // Act
    const early = await cache.get('k', read, { now: T, first });
    await answer(1);
    const later = await cache.get('k', read, { now: T + 1000, first });

    // Assert
    expect(early).toEqual({ v: 0 });
    expect(later).toEqual({ v: 1 });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('after a write the person will look at, reads again at once and makes the next request wait for it', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const first = cache.get('k', read, { tags: ['acme/tienda#7'] });
    await answer(1);
    await first;

    cache.expire('acme/tienda#7', { wait: true });
    expect(read).toHaveBeenCalledTimes(2);
    const next = cache.get('k', read, { tags: ['acme/tienda#7'] });
    expect(read).toHaveBeenCalledTimes(2);
    await answer(2);
    expect(await next).toEqual({ v: 2 });
  });

  it('after a webhook, reads again at once but keeps serving what it has', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const first = cache.get('k', read, { tags: ['acme/tienda'] });
    await answer(1);
    await first;
    cache.expire('acme/tienda');
    expect(read).toHaveBeenCalledTimes(2);
    expect(await cache.get('k', read, { tags: ['acme/tienda'] })).toEqual({ v: 1 });
    await answer(2);
    expect(await cache.get('k', read, { tags: ['acme/tienda'] })).toEqual({ v: 2 });
  });

  it('never keeps a read that started before the write, even if it ends after it', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const first = cache.get('k', read, { tags: ['t'], now: T });
    await answer(1);
    await first;
    // A read under way (the TTL ran out), and then a write.
    void cache.get('k', read, { tags: ['t'], now: T + 2 * TTL });
    cache.expire('t', { wait: true });
    expect(read).toHaveBeenCalledTimes(3);
    const next = cache.get('k', read, { tags: ['t'] });
    await answer(2); // the one from before the write
    await answer(3);
    expect(await next).toEqual({ v: 3 });
    expect(await cache.get('k', read, { tags: ['t'] })).toEqual({ v: 3 });
  });

  it('reads once more after a burst of webhooks during a read, not once per webhook', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const first = cache.get('k', read, { tags: ['r'] });
    await answer(1);
    await first;
    cache.expire('r');
    cache.expire('r');
    cache.expire('r');
    expect(read).toHaveBeenCalledTimes(2);
    await answer(2);
    expect(read).toHaveBeenCalledTimes(3);
    await answer(3);
    expect(await cache.get('k', read, { tags: ['r'] })).toEqual({ v: 3 });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('only expires what has the tag, and does not read again what nobody is looking at', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const a = cache.get('a', read, { tags: ['r', 'r#1'], now: T });
    await answer(1);
    await a;
    const b = cache.get('b', read, { tags: ['r', 'r#2'], now: T });
    await answer(2);
    await b;
    cache.expire('r#1', { now: T + 1000 });
    expect(read).toHaveBeenCalledTimes(3);
    // Nobody asked for either in a while: a webhook leaves them for their next request.
    await answer(1);
    cache.expire('r', { now: T + 10 * 60_000 });
    expect(read).toHaveBeenCalledTimes(3);
    expect(await cache.get('b', read, { tags: ['r', 'r#2'], now: T + 10 * 60_000 })).toEqual({ v: 2 });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('takes in what a write knows, for everything with the tag', async () => {
    const cache = newCache();
    const { read, answer } = reads();
    const a = cache.get('a', read, { tags: ['r#1'] });
    await answer(1);
    await a;
    cache.update('r#1', (d) => ({ ...d, v: d.v + 10 }));
    cache.update('r#9', () => ({ v: 0 }));
    expect(await cache.get('a', read, { tags: ['r#1'] })).toEqual({ v: 11 });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous read with the error when one fails, and stops waiting', async () => {
    const cache = newCache();
    const read = vi.fn().mockResolvedValueOnce({ v: 1 }).mockRejectedValueOnce(new Error('HTTP 502\nmás')).mockResolvedValue({ v: 3 });
    await cache.get('k', read, { tags: ['t'] });
    cache.expire('t', { wait: true });
    expect(await cache.get('k', read, { tags: ['t'] })).toEqual({ v: 1, error: 'HTTP 502' });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('fails the request when `failed` throws, without an unhandled rejection from a read in the background', async () => {
    const cache = new ReadCache<{ v: number }>({
      label: (k) => k,
      ttlMs: () => TTL,
      failed: (previous, _message, error) => {
        if (previous) return previous;
        throw error;
      },
    });
    await expect(cache.get('k', vi.fn().mockRejectedValue(new Error('HTTP 401')), { tags: ['t'] })).rejects.toThrow('HTTP 401');
    const read = vi.fn().mockResolvedValueOnce({ v: 1 }).mockRejectedValue(new Error('HTTP 502'));
    await cache.get('j', read, { tags: ['u'] });
    cache.expire('u');
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get('j', read, { tags: ['u'] })).toEqual({ v: 1 });
  });

  it('forgets what nobody asked for in a while, and drops what it is told to', async () => {
    const cache = newCache();
    const read = vi.fn().mockResolvedValue({ v: 1 });
    await cache.get('a', read, { tags: ['r'], now: T });
    await cache.get('b', read, { tags: ['r'], now: T + 31 * 60_000 });
    expect(cache.has('a')).toBe(false);
    cache.forget('r');
    expect(cache.has('b')).toBe(false);
  });

  it('takes back what a write that failed had shown, unless something newer was read (#1293)', async () => {
    // Arrange
    const cache = newCache();
    let v = 1;
    const read = async () => ({ v });
    const now = () => cache.get('k', read, { tags: ['acme/tienda'] });
    await now();

    // Act
    const back = cache.patch('acme/tienda', () => ({ v: 9 }));
    const shown = await now();
    back();
    const taken = await now();
    const late = cache.patch('acme/tienda', () => ({ v: 9 }));
    v = 3;
    cache.expire('acme/tienda', { wait: true });
    await now();
    late();

    // Assert
    expect([shown, taken, await now()]).toEqual([{ v: 9 }, { v: 1 }, { v: 3 }]);
  });

  it('says what a read for its age brought, not one asked for because something changed (#1293)', async () => {
    // Arrange
    const reconciled = vi.fn();
    const cache = new ReadCache<{ v: number }>({ label: (k) => k, ttlMs: () => TTL, failed: () => ({ v: -1 }), reconciled });
    let v = 1;
    const get = (now: number) => cache.get('k', async () => ({ v: v++ }), { tags: ['acme/tienda'], now });
    await get(T);

    // Act
    cache.expire('acme/tienda', { wait: true });
    await get(T);
    const afterAChange = reconciled.mock.calls.length;
    await get(T + 2 * TTL);
    await new Promise((r) => setTimeout(r, 0));

    // Assert
    expect(afterAChange).toBe(0);
    expect(reconciled.mock.calls).toEqual([['k', { v: 2 }, { v: 3 }]]);
  });

  describe('with a store in the base (#1293)', () => {
    const stored = (had: { v: number } | null) => {
      const store = { load: vi.fn(async () => had), save: vi.fn(async (_key: string, _data: { v: number }) => undefined), caughtUp: vi.fn() };
      const cache = new ReadCache<{ v: number; error?: string }>({
        label: (k) => k,
        ttlMs: () => TTL,
        failed: (previous, error) => ({ ...(previous ?? { v: -1 }), error }),
        store,
      });

      return { store, cache };
    };

    it('serves what the base has right away, and reads it again behind it', async () => {
      // Arrange
      const { store, cache } = stored({ v: 1 });
      const { read, answer } = reads();

      // Act
      const first = await cache.get('k', read);
      await answer(2);
      const next = await cache.get('k', read);

      // Assert
      expect([first, next]).toEqual([{ v: 1 }, { v: 2 }]);
      expect(store.load).toHaveBeenCalledTimes(1);
      expect(store.save.mock.calls).toEqual([['k', { v: 2 }]]);
      expect(store.caughtUp.mock.calls).toEqual([['k']]);
    });

    it('keeps what a write left, and never a read that failed', async () => {
      // Arrange
      const { store, cache } = stored(null);
      const read = vi.fn(async () => ({ v: 1 }));
      await cache.get('k', read, { tags: ['acme/tienda'] });
      read.mockRejectedValue(new Error('caído'));

      // Act
      cache.update('acme/tienda', (d) => ({ v: d.v + 1 }));
      cache.expire('acme/tienda', { wait: true });
      const failed = await cache.get('k', read, { tags: ['acme/tienda'] });
      await new Promise((r) => setTimeout(r, 0));

      // Assert
      expect(failed).toEqual({ v: 2, error: 'caído' });
      expect(store.save.mock.calls.map(([, data]) => data)).toEqual([{ v: 1 }, { v: 2 }]);
    });

    it('waits for the first read only when the base has nothing of it', async () => {
      // Arrange
      const first = { waitMs: 5, meanwhile: () => ({ v: 0 }) };
      const kept = stored({ v: 1 });
      const empty = stored(null);
      const keptReads = reads();
      const emptyReads = reads();

      // Act
      const fromBase = await kept.cache.get('k', keptReads.read, { first });
      const meanwhile = await empty.cache.get('k', emptyReads.read, { first });
      await emptyReads.answer(2);
      const landed = await empty.cache.get('k', emptyReads.read, { first });

      // Assert
      expect([fromBase, meanwhile, landed]).toEqual([{ v: 1 }, { v: 0 }, { v: 2 }]);
      expect(empty.store.save.mock.calls).toEqual([['k', { v: 2 }]]);
    });

    it('reads as always when the base does not answer', async () => {
      // Arrange
      const { store, cache } = stored(null);
      store.load.mockRejectedValue(new Error('sin base'));

      // Act and assert
      expect(await cache.get('k', async () => ({ v: 7 }))).toEqual({ v: 7 });
    });
  });

  describe('looked at by someone', () => {
    it('reads again what is older than asked, and waits for it', async () => {
      // Arrange
      const cache = newCache();
      const { read, answer } = reads();
      const first = cache.get('k', read);
      await answer(1);
      await first;

      // Act
      const recent = await cache.fresh('k', read, { maxAgeMs: 5_000 });
      const looking = cache.fresh('k', read, { maxAgeMs: 5_000, now: Date.now() + 6_000 });
      await answer(2);

      // Assert
      expect([recent, await looking]).toEqual([false, true]);
      expect(await cache.get('k', read)).toEqual({ v: 2 });
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('is not something the periodic queries missed', async () => {
      // Arrange
      const reconciled = vi.fn();
      const cache = new ReadCache<{ v: number }>({ label: (k) => k, ttlMs: () => TTL, reconciled, failed: () => ({ v: -1 }) });
      let v = 0;
      const read = async () => ({ v: ++v });
      await cache.get('k', read);

      // Act
      await cache.fresh('k', read, { maxAgeMs: 5_000, now: Date.now() + 2 * TTL });
      const looked = reconciled.mock.calls.length;
      await cache.get('k', read, { now: Date.now() + 2 * TTL });
      await new Promise((r) => setTimeout(r, 0));

      // Assert
      expect(looked).toBe(0);
      expect(reconciled).toHaveBeenCalledOnce();
    });
  });

  it('reads what changed with nobody looking once per turn, and on asking for it serves what there is', async () => {
    // Arrange
    vi.useFakeTimers();
    try {
      const minute = 60_000;
      const cache = new ReadCache<{ v: number }>({
        label: (k) => k,
        ttlMs: () => TTL,
        background: { forMs: 120 * minute, everyMs: 30 * minute },
        failed: () => ({ v: -1 }),
      });
      let v = 0;
      const read = vi.fn(async () => ({ v: ++v }));
      await cache.get('k', read, { tags: ['acme/tienda#1'] });
      const change = () => cache.expire('acme/tienda#1', { wait: true });

      // Act: two changes in its first half hour, and one in the next.
      await vi.advanceTimersByTimeAsync(5 * minute);
      change();
      await vi.advanceTimersByTimeAsync(5 * minute);
      change();
      const early = read.mock.calls.length;
      await vi.advanceTimersByTimeAsync(20 * minute);
      const turn = read.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5 * minute);
      change();
      const served = await cache.get('k', read, { tags: ['acme/tienda#1'] });
      await vi.advanceTimersByTimeAsync(60 * minute);
      const settled = read.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120 * minute);
      change();
      await vi.advanceTimersByTimeAsync(60 * minute);

      // Assert
      expect([early, turn, served.v, settled, read.mock.calls.length]).toEqual([1, 2, 2, 3, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the read behind a write only for a while, and says when it lands', async () => {
    // Arrange
    const caughtUp = vi.fn();
    const store = { load: async () => null, save: async () => undefined, caughtUp };
    const cache = new ReadCache<{ v: number }>({ store, label: (k) => k, ttlMs: () => TTL, behindMs: 5, failed: () => ({ v: -1 }) });
    const { read, answer } = reads();
    const first = cache.get('k', read, { tags: ['acme/tienda#1'] });
    await new Promise((r) => setTimeout(r, 0));
    await answer(1);
    await first;

    // Act
    cache.expire('acme/tienda#1', { wait: true });
    const slow = await cache.get('k', read, { tags: ['acme/tienda#1'] });
    const before = caughtUp.mock.calls.length;
    await answer(2);
    const landed = await cache.get('k', read, { tags: ['acme/tienda#1'] });

    // Assert
    expect([slow.v, before, landed.v]).toEqual([1, 0, 2]);
    expect(caughtUp.mock.calls).toEqual([['k']]);
  });
});
