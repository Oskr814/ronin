import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { openFakeChange } from './fake-code.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
let base: string;
const config = { githubLogin: 'ronin-agent', previewReservationsDir: '/nonexistent', previewTtlMinutes: 60 };
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'acme/product', productRepoPath: '/repo', worktreeBasePath: base }) }));

let code: FakeCode;
vi.mock('@platform/integrations/registry/code-of.js', async () => {
  const { fakeRepoCode } = await import('./fake-code.js');

  return { codeOf: async (repo: string) => fakeRepoCode(code, repo) };
});
const appDown = vi.fn();
const appPause = vi.fn();
const crashedServices = vi.fn(async (): Promise<object[]> => []);
const startService = vi.fn(async () => {});
vi.mock('@domains/runtime/app.js', () => ({
  appDown: (...args: unknown[]) => appDown(...args),
  appPause: (...args: unknown[]) => appPause(...args),
  appUp: vi.fn(),
  crashedServices: () => crashedServices(),
  startService: (...args: unknown[]) => startService(...(args as [])),
  appStateDir: async (dir: string) => join(dir, '.ronin-app'),
  isAgentCheckout: async () => false,
  removeAppCheckout: (dir: string, label: string) => removeWorktreeDir(dir, label),
  APP_STATE_DIR: '.ronin-app',
}));
const markWorkshopApp = vi.fn();
vi.mock('@platform/agents/workshop.js', () => ({ markWorkshopApp: (...args: unknown[]) => markWorkshopApp(...args), refreshWorkshop: vi.fn() }));
const removeWorktreeDir = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({ removeWorktreeDir: (...args: unknown[]) => removeWorktreeDir(...args) }));
const busy = new Set<number>();
const launchWorker = vi.fn();
const locked = vi.fn();
vi.mock('@platform/workers/worker-launch.js', () => ({
  lockHeld: async (path: string) => [...busy].some((pr) => path.endsWith(`.preview-pr-${pr}.lock`)),
  acquireLock: async (path: string) => {
    locked();
    return ![...busy].some((pr) => path.endsWith(`.preview-pr-${pr}.lock`));
  },
  launchWorker: (...args: unknown[]) => launchWorker(...args),
}));
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: vi.fn() }));

const { launchPreviewUpdates, sweepPreviews } = await import('../preview.js');
const { readPreviewOf, writePreview } = await import('../preview/state.js');

const workshop = () => join(base, 'workshop-ronin-818');
const REPO = 'acme/product';
const comments = (pr: number) => code.world.comments(code.changeRef({ repo: REPO }, pr)).map((c) => c.body);

async function put(pr: number, state: object): Promise<void> {
  await writePreview({
    prNumber: pr,
    status: 'up',
    dir: workshop(),
    appName: 'backoffice',
    sha: 'aaaaaaa1111',
    url: 'https://h:20001',
    published: [],
    startedAt: new Date().toISOString(),
    ...state,
  } as never);
}

describe.skipIf(!TEST_DATABASE_URL)('the preview sweep', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'preview-sweep-'));
    vi.clearAllMocks();
    busy.clear();
    code = new FakeCode();
    config.previewTtlMinutes = 60;
    await db!.deleteFrom('pr_previews').execute();
    await db!.deleteFrom('live_sessions').execute();
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  describe('sweepPreviews', () => {
    it('launches the update of a preview that is behind its PR, without a comment of its own', async () => {
      await put(818, {});
      await openFakeChange(code, REPO, 818);

      await sweepPreviews();

      expect(launchWorker).toHaveBeenCalledWith('domains/previews/worker', { repo: 'acme/product', prNumber: 818, action: 'update' });
      expect(comments(818)).toEqual([]);
      expect(appDown).not.toHaveBeenCalled();
    });

    it('starts again a service that went down, and takes no lock while none has', async () => {
      await put(818, { sha: await openFakeChange(code, REPO, 818) });

      await sweepPreviews();
      const quiet = locked.mock.calls.length;
      crashedServices.mockResolvedValueOnce([{ service: 'api', exitCode: 1, oom: false }]).mockResolvedValueOnce([{ service: 'api', exitCode: 1, oom: false }]);
      await sweepPreviews();

      expect(quiet).toBe(0);
      expect(startService).toHaveBeenCalledWith(workshop(), 'api');
      expect((await readPreviewOf(818))?.crashed).toMatchObject([{ service: 'api', again: false }]);
    });

    it('leaves the services of a preview it just sent to update to its worker', async () => {
      await put(818, {});
      await openFakeChange(code, REPO, 818);

      await sweepPreviews();

      expect(launchWorker).toHaveBeenCalledWith('domains/previews/worker', expect.objectContaining({ prNumber: 818 }));
      expect(crashedServices).not.toHaveBeenCalled();
    });

    it("doesn't try again a commit the preview couldn't follow, only a newer one", async () => {
      const held = await openFakeChange(code, REPO, 818);
      await openFakeChange(code, REPO, 819);
      await put(818, { held: { sha: held, reason: 'cambió el ronin.app.json' } });
      await put(819, { held: { sha: held, reason: 'cambió el ronin.app.json' } });

      await sweepPreviews();

      const updates = launchWorker.mock.calls.filter(([name]) => name === 'domains/previews/worker');
      expect(updates.map(([, req]) => (req as { prNumber: number }).prNumber)).toEqual([819]);
    });

    it('leaves alone a preview on the PR head, one whose worker is busy, and one paused, but for their chats', async () => {
      await put(818, { sha: await openFakeChange(code, REPO, 818) });
      await openFakeChange(code, REPO, 819);
      await openFakeChange(code, REPO, 820);
      await put(819, { sha: 'ccccccc3333' });
      await put(820, { status: 'paused' });
      busy.add(819);

      await sweepPreviews();
      await sweepPreviews();

      expect(launchWorker.mock.calls.map(([name, req]) => [name, (req as { prNumber: number }).prNumber])).toEqual([
        ['domains/previews/live-edit/worker', 818],
        ['domains/previews/live-edit/worker', 819],
      ]);
      expect([...comments(818), ...comments(819), ...comments(820)]).toEqual([]);
    });

    it("starts again the chat of a preview whose chat's process went", async () => {
      // Arrange
      await put(818, { sha: await openFakeChange(code, REPO, 818) });
      await sweepPreviews();
      await db!
        .updateTable('live_sessions')
        .set({ status: 'open', active_at: new Date(Date.now() - 10 * 60_000).toISOString() })
        .execute();
      launchWorker.mockClear();

      // Act
      await sweepPreviews();

      // Assert
      const sessions = await db!.selectFrom('live_sessions').select(['status', 'outcome']).orderBy('started_at').execute();
      expect(sessions).toEqual([
        { status: 'closed', outcome: 'lost' },
        { status: 'starting', outcome: null },
      ]);
      expect(launchWorker).toHaveBeenCalledTimes(1);
    });

    it('takes down the preview of a PR that is no longer open, its data too, and lets its workshop go', async () => {
      await put(818, {});
      await openFakeChange(code, REPO, 818);
      code.world.closeByHand(code.changeRef({ repo: REPO }, 818));

      await sweepPreviews();

      expect(appDown).toHaveBeenCalledWith(workshop());
      expect(await readPreviewOf(818)).toBeNull();
      expect(markWorkshopApp).toHaveBeenCalledWith(workshop(), false);
      expect(removeWorktreeDir).not.toHaveBeenCalled();
      expect(comments(818)).toEqual([]);
    });

    it('pauses a preview past its TTL, keeping its data, and tells the PR how to bring it back', async () => {
      await put(818, { startedAt: '2026-10-14T10:00:00.000Z' });
      await openFakeChange(code, REPO, 818);

      await sweepPreviews(new Date('2026-10-14T11:00:00.000Z'));

      expect(appPause).toHaveBeenCalledWith(workshop());
      expect(appDown).not.toHaveBeenCalled();
      expect(await readPreviewOf(818)).toMatchObject({ status: 'paused', pausedBy: 'ttl' });
      expect(comments(818)).toEqual([expect.stringContaining('llevaba 1 hora arriba')]);
      expect(comments(818)[0]).toContain('Sus datos se guardan');
      expect(launchWorker).not.toHaveBeenCalled();
    });

    it('leaves a preview alone before its TTL, and never pauses one with a TTL of 0', async () => {
      await put(818, { startedAt: '2026-10-14T10:00:00.000Z', sha: await openFakeChange(code, REPO, 818) });

      await sweepPreviews(new Date('2026-10-14T10:59:00.000Z'));
      config.previewTtlMinutes = 0;
      await sweepPreviews(new Date('2030-01-01T00:00:00.000Z'));

      expect(appPause).not.toHaveBeenCalled();
      expect((await readPreviewOf(818))?.status).toBe('up');
    });

    it('starts the count for a preview without one instead of pausing it', async () => {
      await put(818, { startedAt: undefined, sha: await openFakeChange(code, REPO, 818) });

      await sweepPreviews(new Date('2026-10-14T10:00:00.000Z'));

      expect(appPause).not.toHaveBeenCalled();
      expect((await readPreviewOf(818))?.startedAt).toBe('2026-10-14T10:00:00.000Z');
    });

    it('takes down what is left of a preview from before the workshop, with its checkout', async () => {
      await mkdir(join(base, 'preview-pr-700', '.ronin-app'), { recursive: true });
      const listChanges = vi.spyOn(code, 'listChanges');

      await sweepPreviews();

      expect(appDown).toHaveBeenCalledWith(join(base, 'preview-pr-700'));
      expect(removeWorktreeDir).toHaveBeenCalledWith(join(base, 'preview-pr-700'), 'stopPreview');
      expect(listChanges).not.toHaveBeenCalled();
    });
  });

  describe('launchPreviewUpdates', () => {
    it('launches the update of each PR with a preview up and no worker on it', async () => {
      await put(818, {});
      await put(819, {});
      await put(821, { status: 'paused' });
      busy.add(819);
      const read = [vi.spyOn(code, 'listChanges'), vi.spyOn(code, 'getChange')];

      await launchPreviewUpdates([818, 819, 820, 821]);

      expect(launchWorker).toHaveBeenCalledTimes(1);
      expect(launchWorker).toHaveBeenCalledWith('domains/previews/worker', { repo: 'acme/product', prNumber: 818, action: 'update' });
      for (const spy of read) expect(spy).not.toHaveBeenCalled();
    });
  });
});
