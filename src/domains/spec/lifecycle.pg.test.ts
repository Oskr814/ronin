import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

const REPO = 'northwind/shoppingcart';
const states = new Map<number, string>();
const launched: unknown[] = [];

vi.mock('@platform/github/github.js', () => ({ getPrHead: async (n: number) => ({ state: states.get(n) ?? 'OPEN' }) }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: unknown) => launched.push(request) }));
vi.mock('@platform/quotas/gate.js', () => ({ repoQuotaOut: async () => false }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { sweepSpecs } = await import('./lifecycle.js');
const { createSession, getSession, updateSession } = await import('./store.js');

describe.skipIf(!TEST_DATABASE_URL)("a spec's end with its pull request", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  it('ends merged or closed with its pull request, and leaves the open one alone', async () => {
    // Arrange
    const make = async (n: number, pr: number) => {
      const s = await createSession(db, {
        repo: REPO,
        issue: String(n),
        issueNumber: n,
        issueKey: `${REPO}#${n}`,
        workId: null,
        item: `${REPO}#${n}`,
        appName: null,
        requestedBy: 'ana-dev',
        branch: `ronin/${n}/spec`,
        specDir: 'docs/ronin/specs/x',
      });
      await updateSession(db, s.id, { status: 'idle', prNumber: pr, prState: 'open' });
      return s.id;
    };
    const merged = await make(1, 101);
    const closed = await make(2, 102);
    const open = await make(3, 103);
    states.set(101, 'MERGED');
    states.set(102, 'CLOSED');

    // Act
    await withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () => sweepSpecs(db));

    // Assert
    expect(await getSession(db, merged)).toMatchObject({ status: 'closed', outcome: 'merged' });
    expect(await getSession(db, closed)).toMatchObject({ status: 'closed', outcome: 'stopped', error: 'se cerró su pull request sin mergearlo' });
    expect((await getSession(db, open))?.status).toBe('idle');
    expect(launched).toEqual([
      { repo: REPO, session: merged },
      { repo: REPO, session: closed },
    ]);
  });
});
