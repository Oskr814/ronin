import { describe, it, expect, vi, afterEach } from 'vitest';
import { hostname } from 'node:os';
import { sql } from 'kysely';
import { useTestDb } from '../db/use-test-db.js';

// The locks and slots, as rows of Postgres (locks-db.ts; only there since #831).
const db = useTestDb(['locks', 'lock_waits']);

let repo: string | undefined;
vi.mock('../agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: repo ?? 'acme/product' }) }));
async function withActiveRepoName<T>(name: string, fn: () => Promise<T>): Promise<T> {
  repo = name;
  try {
    return await fn();
  } finally {
    repo = undefined;
  }
}

const { tryLockResource, unlockResource, withResourceLock, pinResources, unpinResources, withSlots } = await import('./locks.js');

const held = async (name: string, scope = 'acme/product') =>
  Boolean(await db().selectFrom('locks').select('name').where('scope', '=', scope).where('name', '=', name).executeTakeFirst());

// A lock of another process of this host, live or gone.
const heldBy = (name: string, pid: number, scope = 'acme/product') =>
  db()
    .insertInto('locks')
    .values({ scope, name, holder: `${hostname()}:${pid}`, host: hostname(), pid, lease_until: sql<string>`now() + interval '1 minute'` })
    .execute();

afterEach(async () => {
  await unpinResources();
});

describe('tryLockResource', () => {
  it('lets one job of the process hold a resource at a time', async () => {
    expect(await tryLockResource('issue-1')).toBe(true);
    expect(await tryLockResource('issue-1')).toBe(false);
    await unlockResource('issue-1');
    expect(await held('issue-1')).toBe(false);
    expect(await tryLockResource('issue-1')).toBe(true);
    await unlockResource('issue-1');
  });

  it('respects a lock held by another live process, and takes over one left by a dead one', async () => {
    await heldBy('pr-2', process.ppid);
    expect(await tryLockResource('pr-2')).toBe(false);

    await db().deleteFrom('locks').execute();
    await heldBy('pr-2', 999_999_999);
    expect(await tryLockResource('pr-2')).toBe(true);
    await unlockResource('pr-2');
  });
});

describe('withResourceLock', () => {
  it("skips fn when the resource is taken, in 'skip' mode", async () => {
    await tryLockResource('issue-3');
    const fn = vi.fn(async () => {});
    expect(await withResourceLock('issue-3', 'skip', fn)).toBe(false);
    expect(fn).not.toHaveBeenCalled();
    await unlockResource('issue-3');
  });

  it('releases the resource even when fn throws', async () => {
    await expect(
      withResourceLock('issue-4', 'wait', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await held('issue-4')).toBe(false);
  });
});

describe('pinResources', () => {
  it("hands a pinned resource to the handler's own jobs, and keeps it until unpinned", async () => {
    await pinResources(['pr-5', 'issue-5']);
    expect(await tryLockResource('issue-5')).toBe(true);
    await unlockResource('issue-5');
    expect(await held('issue-5')).toBe(true);

    await unpinResources();
    expect(await held('issue-5')).toBe(false);
    expect(await held('pr-5')).toBe(false);
  });
});

describe('withSlots', () => {
  it('never runs more than `limit` at once', async () => {
    let running = 0;
    let peak = 0;
    const job = () =>
      withSlots('issue', 1, {}, async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running--;
      });
    await Promise.all([job(), job()]);
    expect(peak).toBe(1);
  });

  it('gives each repo its own slots: a full repo never holds another back', async () => {
    // acme/busy has its only slot taken by another live process.
    await heldBy('all-0', process.ppid, 'acme/busy');

    const ran = await withActiveRepoName('acme/idle', () => withSlots('issue', 1, {}, async () => held('all-0', 'acme/idle')));

    expect(ran).toBe(true);
  });

  it("returns fn's result and frees its slots", async () => {
    expect(await withSlots('update', 2, { update: 1 }, async () => 7)).toBe(7);
    expect(await db().selectFrom('locks').select('name').execute()).toEqual([]);
  });

  it('marks a job as waiting while it has no slot, and clears the mark once it has one', async () => {
    const waiting = () => db().selectFrom('lock_waits').select(['kind', 'label', 'repo']).execute();
    let release!: () => void;
    const first = withSlots('issue', 1, {}, () => new Promise<void>((resolve) => (release = resolve)), 'issue #1');
    await vi.waitFor(() => expect(release).toBeDefined());
    const second = withSlots('issue', 1, {}, async () => 'ran', 'issue #2');

    await vi.waitFor(async () => expect(await waiting()).toEqual([{ kind: 'issue', label: 'issue #2', repo: 'acme/product' }]));

    release();
    await first;
    expect(await second).toBe('ran');
    expect(await waiting()).toEqual([]);
  });

  it('leaves no mark for a job that got its slot right away', async () => {
    await withSlots('issue', 1, {}, async () => {});
    expect(await db().selectFrom('lock_waits').select('id').execute()).toEqual([]);
  });
});
