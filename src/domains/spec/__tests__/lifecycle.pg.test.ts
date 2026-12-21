import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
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
const { stopToClose } = await import('../lifecycle.js');
const { createSession, getSession, updateSession } = await import('../store.js');

describe.skipIf(!TEST_DATABASE_URL)("a spec's end", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  describe('stopped because its issue closes', () => {
    let repo: FakeRepo;

    beforeEach(() => {
      launched.length = 0;
      repo = fakeRepo(REPO);
      fake.repo = repo;
    });

    const make = async (n: number) => {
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
      await updateSession(db, s.id, { status: 'idle' });

      return (await getSession(db, s.id))!;
    };
    const stopping = (session: SpecSession) =>
      withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () => stopToClose(db, session, 'luis-qa'));

    it('closes it, and a worker takes its things down', async () => {
      // Arrange
      const session = await make(21);

      // Act
      await stopping(session);

      // Assert
      expect(await getSession(db, session.id)).toMatchObject({ status: 'closed', outcome: 'stopped', stoppedBy: 'luis-qa' });
      expect(launched).toEqual([{ repo: REPO, session: session.id }]);
    });
  });
});
