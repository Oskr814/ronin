import { beforeEach, describe, expect, it, vi } from 'vitest';

// The workshop a preview builds from says it has an app before the build
// starts: the tick's sweep takes the workshop of a branch without one of
// ronin's PRs, and a compose up of minutes used to run with nothing to keep
// it (a branch of a person's, the app's files gone halfway).
const calls: string[] = [];
const appUp = vi.fn();
vi.mock('@platform/agents/run-group.js', () => ({ previewRunGroup: vi.fn(), withRunGroup: vi.fn() }));
vi.mock('@platform/agents/workshop.js', () => ({
  markWorkshopApp: async (_dir: string, on: boolean) => {
    calls.push(`app ${on}`);
  },
}));
vi.mock('@platform/config/config.js', () => ({ config: { previewPortRange: '20000-20009', previewPrepareData: false } }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ fs: { exists: async () => false, rm: vi.fn(), writeFile: vi.fn() } }) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@domains/runtime/app.js', () => ({
  appDown: vi.fn(),
  appPause: vi.fn(),
  appStateDir: async (dir: string) => `${dir}/.ronin-app`,
  appUp: (...args: unknown[]) => appUp(...args),
  checkoutAgent: async () => null,
  removeAppCheckout: vi.fn(),
}));
vi.mock('@domains/runtime/manifest.js', () => ({
  appsTouched: () => [],
  parseAppManifest: () => ({ apps: { dashboard: { path: 'apps/dashboard' } } }),
  publicUrl: () => 'http://preview.localhost:20000',
}));
vi.mock('../preview/checkout.js', () => ({ previewCheckout: async () => ({ dir: '/w/workshop-fix-x', sha: 'aaaaaaa', moved: false }) }));
vi.mock('../preview/data.js', () => ({ prepareData: vi.fn() }));
vi.mock('../preview/dirs.js', () => ({ legacyPreviewDirFor: () => '/w/legacy' }));
vi.mock('../preview/room.js', () => ({
  makeRoom: async () => {
    calls.push('room');
  },
}));
vi.mock('../preview/manifest.js', () => ({
  previewManifest: async () => '{}',
  prFiles: async () => [],
  previewPorts: () => [3000],
  resolvePreviewArgs: () => ({ appName: 'dashboard', implicit: false }),
  undeclaredAppFolders: async () => [],
}));
vi.mock('../preview/publish.js', () => ({
  previewHost: async () => ({ publicHost: 'preview.localhost', publicScheme: 'http' }),
  servePort: vi.fn(),
  unservePort: vi.fn(),
}));
vi.mock('../preview/replies.js', () => ({ untouchedAppNote: () => '' }));
vi.mock('../preview/state.js', () => ({
  deletePreview: vi.fn(),
  markPrepared: vi.fn(),
  patchPreview: vi.fn(),
  previewManifestPath: async () => '/w/workshop-fix-x/.ronin-app/manifest.json',
  readPreviewOf: async () => null,
  recordTimings: vi.fn(),
  reservations: () => ({ allocatePort: async () => 20000, releasePorts: vi.fn(), releaseSlots: vi.fn() }),
  writePreview: vi.fn(),
}));

const { startPreview } = await import('../preview/start.js');
const { recordTimings, writePreview } = await import('../preview/state.js');

const pr = { branch: 'fix/x', headSha: 'aaaaaaa', base: 'main' } as never;

beforeEach(() => {
  calls.length = 0;
  appUp.mockReset();
});

describe('startPreview and its workshop', () => {
  it('says the workshop has an app before making room and building it', async () => {
    appUp.mockImplementation(async () => {
      calls.push('up');

      return { app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000' };
    });

    await startPreview(7, pr);

    expect(calls).toEqual(['app true', 'room', 'up']);
  });

  it('keeps how long each step took and until the URL was ready, and tells it in the log', async () => {
    const steps = [
      { step: 'compose', ms: 165_000, outcome: 'ran' },
      { step: 'baseUrl', ms: 3_000, outcome: 'ran' },
    ];
    appUp.mockResolvedValue({ app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000', steps });

    await startPreview(7, pr);

    expect(vi.mocked(writePreview).mock.calls.at(-1)?.[0].timings).toEqual({ kind: 'start', at: expect.any(String), steps, urlMs: expect.any(Number) });
    expect(recordTimings).toHaveBeenCalledWith(7, {}, true);
  });

  it('takes the mark back when the build fails', async () => {
    appUp.mockRejectedValue(new Error('service "init" didn\'t complete successfully: exit 1'));

    const started = startPreview(7, pr);

    await expect(started).rejects.toThrow('exit 1');
    expect(calls).toEqual(['app true', 'room', 'app false']);
  });
});
