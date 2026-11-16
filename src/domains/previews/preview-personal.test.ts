import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Previews in personal mode (#596): published on the dev's 127.0.0.1 by
// ronin's own process, never through Tailscale, and told in the dashboard.
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

let base: string;
const config = { githubLogin: 'ana', mode: 'personal', previewReservationsDir: '/nonexistent', previewTtlMinutes: 60 };
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'contoso/contoso', productRepoPath: '/repo', worktreeBasePath: base }),
}));

const listOpenPrHeads = vi.fn();
const commentOnSpecPr = vi.fn();
vi.mock('@platform/github/github.js', () => ({
  listOpenPrHeads: (...args: unknown[]) => listOpenPrHeads(...args),
  commentOnSpecPr: (...args: unknown[]) => commentOnSpecPr(...args),
}));
const appDown = vi.fn();
vi.mock('../product-app/runtime.js', () => ({
  appDown: (...args: unknown[]) => appDown(...args),
  appUp: vi.fn(),
  appStateDir: async (dir: string) => join(dir, '.ronin-app'),
  isAgentCheckout: async () => false,
  removeAppCheckout: (dir: string, label: string) => removeWorktreeDir(dir, label),
  APP_STATE_DIR: '.ronin-app',
}));
const removeWorktreeDir = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({ removeWorktreeDir: (...args: unknown[]) => removeWorktreeDir(...args) }));
vi.mock('@platform/workers/worker-launch.js', () => ({ lockHeld: async () => false, acquireLock: vi.fn(), launchWorker: vi.fn() }));
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: vi.fn() }));

const { publishedPreviewPorts, renderPreviewReady, stopLeftoverPreviews, sweepPreviews, waitForLocalPublish } = await import('./preview.js');

async function writePreview(pr: number, state: object | null): Promise<void> {
  const dir = join(base, `preview-pr-${pr}`, '.ronin-app');
  await mkdir(dir, { recursive: true });
  if (state)
    await writeFile(
      join(dir, 'preview.json'),
      JSON.stringify({
        prNumber: pr,
        appName: 'webapp',
        sha: 'aaaaaaa',
        url: 'http://preview.localhost:20000',
        published: [],
        startedAt: new Date().toISOString(),
        ...state,
      }),
    );
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'preview-personal-'));
  vi.clearAllMocks();
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('the ports the local publisher opens', () => {
  it("are every preview's, as its state says", async () => {
    await writePreview(818, {
      published: [
        { public: 20000, local: 41234 },
        { public: 20001, local: 41235 },
      ],
    });
    await writePreview(819, { published: [{ public: 20002, local: 5173 }] });
    await writePreview(820, null);
    await mkdir(join(base, 'ronin-844-slice-1'));

    const ports = await publishedPreviewPorts();

    expect(ports).toEqual(
      expect.arrayContaining([
        { public: 20000, local: 41234 },
        { public: 20001, local: 41235 },
        { public: 20002, local: 5173 },
      ]),
    );
    expect(ports).toHaveLength(3);
  });
});

describe('stopLeftoverPreviews', () => {
  it('takes down, at boot, the previews a state still names: their apps went with the container', async () => {
    await writePreview(818, { published: [{ public: 20000, local: 41234 }] });
    await writePreview(820, null);

    await stopLeftoverPreviews();

    expect(removeWorktreeDir).toHaveBeenCalledTimes(1);
    expect(removeWorktreeDir).toHaveBeenCalledWith(join(base, 'preview-pr-818'), 'stopPreview');
    expect(appDown).toHaveBeenCalledWith(join(base, 'preview-pr-818'));
  });
});

describe('a preview past its TTL in personal mode', () => {
  it('goes without a comment on the pull request: the dev sees it in the dashboard', async () => {
    await writePreview(818, { startedAt: '2026-10-14T10:00:00.000Z' });
    listOpenPrHeads.mockResolvedValue([{ number: 818, headRefOid: 'aaaaaaa' }]);

    await sweepPreviews(new Date('2026-10-14T11:00:00.000Z'));

    expect(removeWorktreeDir).toHaveBeenCalledWith(join(base, 'preview-pr-818'), 'stopPreview');
    expect(commentOnSpecPr).not.toHaveBeenCalled();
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
  it('says it opens on this machine, and to take it down from the dashboard', () => {
    const body = renderPreviewReady({ appName: 'webapp', sha: 'abcdef1234567', url: 'http://preview.localhost:20000', users: [] }, 'ana', 60);

    expect(body).toContain('**http://preview.localhost:20000**');
    expect(body).toContain('Se abre en este equipo');
    expect(body).toContain('tablero');
    expect(body).not.toContain('tailnet');
    expect(body).not.toContain('/preview stop');
  });
});
