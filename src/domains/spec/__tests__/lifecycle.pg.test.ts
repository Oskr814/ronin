import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { fakeRepo } from '@domains/model/__tests__/fake-repo.js';

const REPO = 'northwind/shoppingcart';
const launched: unknown[] = [];

// The repo's code integration, the fake (#970).
const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: unknown) => launched.push(request) }));
vi.mock('@platform/quotas/gate.js', () => ({ repoQuotaOut: async () => false }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { sweepSpecs } = await import('../lifecycle.js');
const { createSession, getSession, updateSession } = await import('../store.js');
const { setSpecPrState } = await import('@domains/model/pr-flags.js');

describe.skipIf(!TEST_DATABASE_URL)("a spec's end with its pull request", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  it('ends merged or closed with its pull request, and leaves the open one and the one merged by hand not started yet alone', async () => {
    // Arrange
    const repo = fakeRepo(REPO);
    fake.repo = repo;
    const ana = { id: '7', login: 'ana' };
    const make = async (n: number, pr: number) => {
      await repo.open({ branch: `ronin/${n}/spec`, number: pr });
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
    const byHand = await make(4, 104);
    const startedByHand = await make(5, 105);
    for (const pr of [101, 104, 105]) repo.code.world.mergeByHand(repo.change(pr), ana);
    repo.code.world.closeByHand(repo.change(102));
    // Its work started already: the model says so (#970), not a label.
    await setSpecPrState(db, REPO, 101, 'done');
    await setSpecPrState(db, REPO, 105, 'done');

    // Act
    await withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () => sweepSpecs(db));

    // Assert
    expect(await getSession(db, merged)).toMatchObject({ status: 'closed', outcome: 'merged' });
    expect(await getSession(db, closed)).toMatchObject({ status: 'closed', outcome: 'stopped', error: 'se cerró su pull request sin mergearlo' });
    expect((await getSession(db, open))?.status).toBe('idle');
    // Merged by hand, its work not started yet: open until the tick starts it.
    expect((await getSession(db, byHand))?.status).toBe('idle');
    expect(await getSession(db, startedByHand)).toMatchObject({ status: 'closed', outcome: 'merged' });
    expect(launched).toEqual([
      { repo: REPO, session: merged },
      { repo: REPO, session: closed },
      { repo: REPO, session: startedByHand },
    ]);
  });
});
