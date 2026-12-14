import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { openFakeChange } from './fake-code.js';

// Previews in personal mode (#596): published on the dev's 127.0.0.1 by
// ronin's own process, never through Tailscale, and told in the dashboard.
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
let base: string;
const config = { githubLogin: 'ana', mode: 'personal', previewReservationsDir: '/nonexistent', previewTtlMinutes: 60 };
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'contoso/contoso', productRepoPath: '/repo', worktreeBasePath: base }),
}));

let code: FakeCode;
vi.mock('@platform/integrations/registry/code-of.js', async () => {
  const { fakeRepoCode } = await import('./fake-code.js');

  return { codeOf: async (repo: string) => fakeRepoCode(code, repo) };
});
const appPause = vi.fn();
vi.mock('@domains/runtime/app.js', () => ({
  appDown: vi.fn(),
  appPause: (...args: unknown[]) => appPause(...args),
  appUp: vi.fn(),
  appStateDir: async (dir: string) => join(dir, '.ronin-app'),
  isAgentCheckout: async () => false,
  removeAppCheckout: vi.fn(),
  APP_STATE_DIR: '.ronin-app',
}));
vi.mock('@platform/agents/workshop.js', () => ({ markWorkshopApp: vi.fn(), refreshWorkshop: async () => true }));
vi.mock('@platform/workers/worker-launch.js', () => ({ lockHeld: async () => false, acquireLock: async () => true, launchWorker: vi.fn() }));
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: vi.fn() }));

const { renderPreviewReady, stopLeftoverPreviews, sweepPreviews, waitForLocalPublish } = await import('../preview.js');
const { readPreviewOf, writePreview } = await import('../preview/state.js');

const put = (pr: number, state: object) =>
  writePreview({
    prNumber: pr,
    status: 'up',
    dir: '/w/workshop-x',
    appName: 'webapp',
    sha: 'aaaaaaa',
    url: 'http://preview.localhost:20000',
    published: [],
    startedAt: new Date().toISOString(),
    ...state,
  } as never);

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'preview-personal-'));
  vi.clearAllMocks();
  code = new FakeCode({ actor: { profile: 'personal', identity: { id: '1', login: 'ana' } } });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe.skipIf(!TEST_DATABASE_URL)('previews in personal mode', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    await db!.deleteFrom('pr_previews').execute();
  });

  it('pauses, at boot, the previews up: their processes went with the container', async () => {
    await put(818, { published: [{ public: 20000, local: 41234 }] });
    await put(819, { status: 'paused' });

    await stopLeftoverPreviews();

    expect(appPause).toHaveBeenCalledTimes(1);
    expect(await readPreviewOf(818)).toMatchObject({ status: 'paused', pausedBy: 'restart' });
  });

  it('pauses one past its TTL without a comment on the pull request: the dev sees it in the dashboard', async () => {
    await put(818, { startedAt: '2026-10-14T10:00:00.000Z', sha: await openFakeChange(code, 'contoso/contoso', 818) });

    await sweepPreviews(new Date('2026-10-14T11:00:00.000Z'));

    expect((await readPreviewOf(818))?.status).toBe('paused');
    expect(code.world.comments(code.changeRef({ repo: 'contoso/contoso' }, 818))).toEqual([]);
  });
});

describe('waitForLocalPublish', () => {
  it('returns once something listens on the port', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };

    await expect(waitForLocalPublish(port, 1_000)).resolves.toBeUndefined();

    await new Promise((resolve) => server.close(resolve));
  });

  it('fails when the publisher never opens it, naming the port', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await new Promise((resolve) => server.close(resolve));

    await expect(waitForLocalPublish(port, 300)).rejects.toThrow(`puerto ${port}`);
  });
});

describe('renderPreviewReady in personal mode', () => {
  it('says it opens on this machine, without the command to take it down', () => {
    const body = renderPreviewReady({ appName: 'webapp', sha: 'abcdef1234567', url: 'http://preview.localhost:20000', users: [] }, 'ana', 60);

    expect(body).toContain('**http://preview.localhost:20000**');
    expect(body).toContain('se abre en este equipo');
    expect(body).not.toContain('tailnet');
    expect(body).not.toContain('/preview stop');
  });
});
