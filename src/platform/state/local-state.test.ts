import { describe, it, expect } from 'vitest';
import { useTestDb } from '../db/use-test-db.js';
import { fromEntries, toEntries } from './local-state-db.js';
import type { LocalState } from './local-state.js';

// Each repo's state, in repo_state (#235, stage 3.3; only there since #831).
const db = useTestDb(['repo_state']);

const {
  incrementChecksPendingCount,
  resetChecksPendingCount,
  withLocalStateLock,
  readLocalState,
  getLastReviewedSha,
  setLastReviewedSha,
  pruneLastReviewedSha,
  getProcessedComments,
  recordProcessedComment,
  getBlocks,
  recordBlock,
  rememberedRepoCi,
} = await import('./local-state.js');
const { readLocalState: read, writeLocalState } = await import('./local-state.js');
const { withActiveRepo } = await import('../agents/repo-context.js');

function withRepo<T>(repo: string, fn: () => Promise<T>): Promise<T> {
  return withActiveRepo({ productRepo: repo, productRepoPath: '/tmp/unused' }, fn);
}

describe('withLocalStateLock', () => {
  it('serializes overlapping critical sections instead of interleaving them', async () => {
    const order: string[] = [];
    const a = withLocalStateLock(async () => {
      order.push('a-start');
      await new Promise((r) => setTimeout(r, 10));
      order.push('a-end');
    });
    const b = withLocalStateLock(async () => {
      order.push('b-start');
      await new Promise((r) => setTimeout(r, 0));
      order.push('b-end');
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
  });

  it('does not stay locked forever after a critical section throws', async () => {
    await expect(
      withLocalStateLock(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    await expect(withLocalStateLock(async () => 'ok')).resolves.toBe('ok');
  });
});

describe('incrementChecksPendingCount — concurrent calls', () => {
  it('never loses an update under concurrent increments', async () => {
    await withRepo('owner/repo-a', async () => {
      await Promise.all(Array.from({ length: 20 }, () => incrementChecksPendingCount(229)));
      const state = await readLocalState();
      expect(state.checksPendingCounts['229']).toBe(20);
    });
  });

  it('a concurrent reset does not clobber an in-flight increment', async () => {
    await withRepo('owner/repo-a', async () => {
      await Promise.all([incrementChecksPendingCount(229), incrementChecksPendingCount(229), resetChecksPendingCount(229), incrementChecksPendingCount(229)]);

      expect((await readLocalState()).checksPendingCounts['229']).toBeGreaterThanOrEqual(1);
    });
  });
});

describe('per-repo namespacing', () => {
  it('keeps checksPendingCounts separate between two repos', async () => {
    await withRepo('owner/repo-a', () => incrementChecksPendingCount(229));

    const stateA = await withRepo('owner/repo-a', readLocalState);
    const stateB = await withRepo('owner/repo-b', readLocalState);

    expect(stateA.checksPendingCounts['229']).toBe(1);
    expect(stateB.checksPendingCounts['229']).toBeUndefined();
  });
});

describe('getLastReviewedSha / setLastReviewedSha', () => {
  it('returns undefined when no SHA was ever recorded for that PR', async () => {
    await withRepo('owner/repo-a', async () => {
      expect(await getLastReviewedSha(305)).toBeUndefined();
    });
  });

  it('round-trips a recorded SHA', async () => {
    await withRepo('owner/repo-a', async () => {
      await setLastReviewedSha(305, 'abc123');
      expect(await getLastReviewedSha(305)).toBe('abc123');
    });
  });

  it('overwrites a previously recorded SHA for the same PR', async () => {
    await withRepo('owner/repo-a', async () => {
      await setLastReviewedSha(305, 'abc123');
      await setLastReviewedSha(305, 'def456');
      expect(await getLastReviewedSha(305)).toBe('def456');
    });
  });

  it('keeps lastReviewedSha separate between two repos', async () => {
    await withRepo('owner/repo-a', () => setLastReviewedSha(305, 'abc123'));

    const shaA = await withRepo('owner/repo-a', () => getLastReviewedSha(305));
    const shaB = await withRepo('owner/repo-b', () => getLastReviewedSha(305));

    expect(shaA).toBe('abc123');
    expect(shaB).toBeUndefined();
  });
});

describe('pruneLastReviewedSha', () => {
  it('drops entries for PRs that are no longer open, keeping the rest', async () => {
    await withRepo('owner/repo-a', async () => {
      await setLastReviewedSha(305, 'abc123');
      await setLastReviewedSha(306, 'def456');

      await pruneLastReviewedSha([306]);

      expect(await getLastReviewedSha(305)).toBeUndefined();
      expect(await getLastReviewedSha(306)).toBe('def456');
    });
  });

  it('clears everything when no external PR is open anymore', async () => {
    await withRepo('owner/repo-a', async () => {
      await setLastReviewedSha(305, 'abc123');

      await pruneLastReviewedSha([]);

      expect((await readLocalState()).lastReviewedSha).toEqual({});
    });
  });

  it('leaves checksPendingCounts untouched', async () => {
    await withRepo('owner/repo-a', async () => {
      await incrementChecksPendingCount(229);
      await setLastReviewedSha(305, 'abc123');

      await pruneLastReviewedSha([]);

      expect((await readLocalState()).checksPendingCounts['229']).toBe(1);
    });
  });
});

describe('processed comments', () => {
  it('records a comment as done, per repo, and prunes entries past the age limit', async () => {
    await withRepo('acme/product', async () => {
      await recordProcessedComment('issue-1', 1000);
      expect(await getProcessedComments()).toEqual(new Set(['issue-1']));
      const state = await readLocalState();
      state.processedComments['issue-old'] = new Date(Date.now() - 5000).toISOString();
      const { writeLocalState } = await import('./local-state.js');
      await writeLocalState(state);
      await recordProcessedComment('review-2', 1000);
      expect(await getProcessedComments()).toEqual(new Set(['issue-1', 'review-2']));
    });
    await withRepo('acme/other', async () => {
      expect((await getProcessedComments()).size).toBe(0);
    });
  });
});

describe('blocks', () => {
  const block = (reason: string, at: string) => ({ reason, url: 'https://github.com/acme/product/issues/1', at });

  it('keeps the latest reason per item, per repo', async () => {
    await withRepo('acme/product', async () => {
      await recordBlock(1, block('e2e falla', '2026-10-16T01:00:00Z'), 1000 * 60);
      await recordBlock(1, block('falta un secreto', '2026-10-16T01:00:10Z'), 1000 * 60);
      await recordBlock(2, block('spec ambiguo', '2026-10-16T01:00:20Z'), 1000 * 60);
      expect(await getBlocks()).toEqual({ 1: block('falta un secreto', '2026-10-16T01:00:10Z'), 2: block('spec ambiguo', '2026-10-16T01:00:20Z') });
    });
    await withRepo('acme/other', async () => {
      expect(await getBlocks()).toEqual({});
    });
  });

  it('prunes reasons past the age limit', async () => {
    await withRepo('acme/product', async () => {
      await recordBlock(1, block('viejo', '2026-01-01T00:00:00Z'), 1000);
      await recordBlock(2, block('nuevo', '2026-10-16T00:00:00Z'), 1000);
      expect(Object.keys(await getBlocks())).toEqual(['2']);
    });
  });
});

describe('rememberedRepoCi', () => {
  const T0 = Date.parse('2026-11-20T21:00:00Z');

  it('keeps what a tick read for the next ones, and asks again once it is 10 minutes old', async () => {
    const asked: boolean[] = [];
    const read = async () => {
      asked.push(true);
      return false;
    };

    const first = await withRepo('acme/docs', () => rememberedRepoCi('acme/docs', read, undefined, T0));
    const next = await withRepo('acme/docs', () => rememberedRepoCi('acme/docs', read, undefined, T0 + 9 * 60_000));
    const old = await withRepo('acme/docs', () => rememberedRepoCi('acme/docs', read, undefined, T0 + 11 * 60_000));

    expect([first, next, old]).toEqual([false, false, false]);
    expect(asked).toHaveLength(2);
  });

  it("runs CI when GitHub can't tell, and keeps nothing; outside the repo's run, asks every time", async () => {
    let answer: boolean | null = null;
    const read = async () => answer;

    const unknown = await withRepo('acme/docs', () => rememberedRepoCi('acme/docs', read, undefined, T0));
    answer = false;
    const outside = await withRepo('acme/tienda', () => rememberedRepoCi('acme/docs', read, undefined, T0));
    const kept = await withRepo('acme/tienda', () => readLocalState());

    expect(unknown).toBe(true);
    expect(outside).toBe(false);
    expect(kept.repoCi).toBeUndefined();
  });
});

describe('repo_state', () => {
  it('writes only the entries that changed, and deletes the ones gone', async () => {
    await withActiveRepo({ productRepo: 'acme/product', productRepoPath: '/tmp/unused' }, async () => {
      const state = await read();
      state.claimedIssues = [3, 1];
      state.checksPendingCounts = { 7: 2 };
      await writeLocalState(state);
      const before = await db().selectFrom('repo_state').select(['kind', 'key', 'updated_at']).execute();
      expect(before).toHaveLength(3);

      await new Promise((r) => setTimeout(r, 20));
      state.claimedIssues = [3];
      await writeLocalState(state);
      const after = await db().selectFrom('repo_state').select(['kind', 'key', 'updated_at']).orderBy('key').execute();
      expect(after.map((r) => r.key)).toEqual(['3', '7']);
      const same = (key: string) => before.find((r) => r.key === key)!.updated_at.getTime() === after.find((r) => r.key === key)!.updated_at.getTime();
      expect(same('3') && same('7')).toBe(true);
      expect((await read()).claimedIssues).toEqual([3]);
    });
  });
});

describe('toEntries / fromEntries', () => {
  it('round-trips every field, and tells "never seeded" from empty', () => {
    const state: LocalState = {
      claimedIssues: [4, 12],
      checksPendingCounts: { 30: 2 },
      lastReviewedSha: { 31: 'abc' },
      internalReviewedSha: { 32: 'def' },
      internalReviewFailed: { 33: 'fed' },
      internalReviewUnfixed: { 32: 'def' },
      internalReviewSeeded: true,
      failureSignatures: { 30: { h1: 2 } },
      fixReports: { 30: ['Cambié el puerto del test.'] },
      nightlyExploration: { web: '2026-10-20' },
      processedComments: { 'issue-1': '2026-10-20T00:00:00Z' },
      blocks: { 4: { reason: 'r', url: 'u', at: '2026-10-20T00:00:00Z' } },
      ownApprovals: { 34: { sha: 'aaa', by: 'ana-dev', at: '2026-11-18T00:00:00Z' } },
      autoMergeDefaulted: [],
      labelsImported: ['auto-merge', 'spec'],
    };
    expect(fromEntries(toEntries(state))).toEqual(state);
    const { autoMergeDefaulted: _, labelsImported: _labels, ...unseeded } = state;
    expect(fromEntries(toEntries(unseeded))).toEqual(unseeded);
  });
});
