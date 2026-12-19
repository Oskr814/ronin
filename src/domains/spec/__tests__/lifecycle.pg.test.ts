import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';
import type { SpecSession } from '../store.js';

const REPO = 'northwind/shoppingcart';
const launched: unknown[] = [];

// The repo's code integration, the fake (#970).
const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: unknown) => launched.push(request) }));
vi.mock('@platform/quotas/gate.js', () => ({ repoQuotaOut: async () => false }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { stopToClose, sweepSpecs } = await import('../lifecycle.js');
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

  describe('stopped because its issue closes', () => {
    let repo: FakeRepo;

    beforeEach(() => {
      launched.length = 0;
      repo = fakeRepo(REPO);
      fake.repo = repo;
    });

    const make = async (n: number, pr?: number) => {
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
      if (pr !== undefined) await repo.open({ branch: `ronin/${n}/spec`, number: pr });
      await updateSession(db, s.id, { status: 'idle', ...(pr !== undefined ? { prNumber: pr, prState: 'open' as const } : {}) });

      return (await getSession(db, s.id))!;
    };
    const stopping = (session: SpecSession) =>
      withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () => stopToClose(db, session, 'luis-qa'));
    const stateOf = async (pr: number) => (await repo.code.getChange(repo.change(pr))).state;

    it('closes it, and a worker takes its things down', async () => {
      // Arrange
      const session = await make(21);

      // Act
      await stopping(session);

      // Assert
      expect(await getSession(db, session.id)).toMatchObject({ status: 'closed', outcome: 'stopped', stoppedBy: 'luis-qa' });
      expect(launched).toEqual([{ repo: REPO, session: session.id }]);
    });

    it('closes its open pull request without merging it', async () => {
      // Arrange
      const session = await make(22, 122);

      // Act
      await stopping(session);

      // Assert
      expect(await stateOf(122)).toBe('closed');
      expect(await getSession(db, session.id)).toMatchObject({ status: 'closed', outcome: 'stopped', stoppedBy: 'luis-qa' });
    });

    it('leaves the spec as it was when its pull request could not be closed, and trying again stops it', async () => {
      // Arrange
      const session = await make(23, 123);
      repo.code.failures.failNext('closeChange', new IntegrationError('transient', 'se cortó'));

      // Act
      const failed = stopping(session);
      await expect(failed).rejects.toThrow('se cortó');
      const after = await getSession(db, session.id);
      const launchedThen = launched.length;
      await stopping(session);

      // Assert
      expect(after).toMatchObject({ status: 'idle', outcome: null, stoppedBy: null });
      expect(launchedThen).toBe(0);
      expect(await stateOf(123)).toBe('closed');
      expect((await getSession(db, session.id))?.status).toBe('closed');
    });

    it('ends merged one whose pull request was merged and its work started, and refuses the one not started yet', async () => {
      // Arrange
      const started = await make(24, 124);
      const waiting = await make(25, 125);
      for (const pr of [124, 125]) repo.code.world.mergeByHand(repo.change(pr), { id: '7', login: 'ana' });
      await setSpecPrState(db, REPO, 124, 'done');

      // Act
      await stopping(started);
      const refused = stopping(waiting);

      // Assert
      await expect(refused).rejects.toMatchObject({ status: 409, message: expect.stringContaining('#125 del spec ya se mergeó') });
      expect(await getSession(db, started.id)).toMatchObject({ status: 'closed', outcome: 'merged' });
      expect((await getSession(db, waiting.id))?.status).toBe('idle');
    });
  });
});
