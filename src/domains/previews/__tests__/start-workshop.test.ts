import { beforeEach, describe, expect, it, vi } from 'vitest';

// The workshop a preview builds from says it has an app before the build
// starts: the tick's sweep takes the workshop of a branch without one of
// ronin's PRs, and a compose up of minutes used to run with nothing to keep
// it (a branch of a person's, the app's files gone halfway).
const calls: string[] = [];
const appUp = vi.fn();
// The group each agent of the preview ran in.
const groups: string[] = [];
let made = 0;
vi.mock('@platform/agents/run-group.js', () => ({
  previewRunGroup: (pr: number) => `preview:${pr}:${++made}`,
  withRunGroup: async (group: string, fn: () => Promise<unknown>) => {
    groups.push(group);

    return fn();
  },
}));
vi.mock('@platform/agents/workshop.js', () => ({
  markWorkshopApp: async (_dir: string, on: boolean) => {
    calls.push(`app ${on}`);
  },
}));
const config = { previewPortRange: '20000-20009', previewPrepareData: false };
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ fs: { exists: async () => false, readdir: async () => [], rm: vi.fn(), writeFile: vi.fn() } }) }));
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
vi.mock('../preview/check.js', () => ({ checkPreview: vi.fn() }));
vi.mock('../preview/checkout.js', () => ({ previewCheckout: async () => ({ dir: '/w/workshop-fix-x', sha: 'aaaaaaa', moved: false }) }));
const seedOnlyData = vi.fn();
const saveData = vi.fn(async () => {});
const writePreview = vi.fn();
vi.mock('../preview/data.js', () => ({ prepareData: vi.fn(), saveData, seedOnlyData }));
vi.mock('../preview/dirs.js', () => ({ legacyPreviewDirFor: () => '/w/legacy' }));
vi.mock('../preview/room.js', () => ({
  makeRoom: async () => {
    calls.push('room');
  },
}));
vi.mock('../preview/manifest.js', () => ({
  NoManifestError: class extends Error {},
  previewManifest: async () => '{}',
  prFiles: async () => [],
  previewPorts: () => [3000],
  resolvePreviewArgs: () => ({ appName: 'dashboard', implicit: false }),
  undeclaredAppFolders: async () => [],
}));
// The repair loop has tests of its own (repair.test.ts): here, one try, after asking the agent when a test says so.
let repairs = false;
// What the agent does with its run: here, try a manifest when a test says so.
const agent = vi.fn();
vi.mock('../preview/repair.js', () => ({
  AppUpFailure: class extends Error {},
  agentForManifest: () => agent,
  failureLogs: async () => '',
  upWithRepair: async ({
    manifest,
    up,
    ask,
  }: {
    manifest: string;
    up: (m: string) => Promise<unknown>;
    ask: (request: unknown, tryUp: unknown) => Promise<unknown>;
  }) => {
    if (repairs) await ask({}, up);

    return { value: await up(manifest), manifest };
  },
}));
vi.mock('../preview/publish.js', () => ({
  previewHost: async () => ({ publicHost: 'preview.localhost', publicScheme: 'http' }),
  servePort: vi.fn(),
  unservePort: vi.fn(),
}));
vi.mock('@domains/runtime/preview-vars.js', () => ({ dropPreviewVars: vi.fn(), readPreviewVars: async () => ({ vars: {}, version: '' }) }));
vi.mock('../preview/replies.js', () => ({ untouchedAppNote: () => '' }));
vi.mock('../preview/state.js', () => ({
  deletePreview: vi.fn(),
  markPrepared: vi.fn(),
  patchPreview: vi.fn(),
  previewManifestPath: async () => '/w/workshop-fix-x/.ronin-app/manifest.json',
  readPreviewOf: async () => null,
  recordTimings: vi.fn(),
  reservations: () => ({ allocatePort: async () => 20000, releasePorts: vi.fn(), releaseSlots: vi.fn() }),
  writePreview,
}));

const { startPreview } = await import('../preview/start.js');
const { recordTimings } = await import('../preview/state.js');

const pr = { branch: 'fix/x', headSha: 'aaaaaaa', base: 'main' } as never;

beforeEach(() => {
  calls.length = 0;
  appUp.mockReset();
  vi.clearAllMocks();
  config.previewPrepareData = false;
  groups.length = 0;
  repairs = false;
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

    expect(writePreview.mock.calls.at(-1)?.[0].timings).toEqual({ kind: 'start', at: expect.any(String), steps, urlMs: expect.any(Number) });
    expect(recordTimings).toHaveBeenCalledWith(7, {}, true);
  });

  it('takes the mark back when the build fails', async () => {
    appUp.mockRejectedValue(new Error('service "init" didn\'t complete successfully: exit 1'));

    const started = startPreview(7, pr);

    await expect(started).rejects.toThrow('exit 1');
    expect(calls).toEqual(['app true', 'room', 'app false']);
  });
});

describe('startPreview when the base seed is enough', () => {
  it('hands the data over with the URL, without preparing anything', async () => {
    // Arrange
    config.previewPrepareData = true;
    const seeded = { preparado: [], noPreparado: [], seedOnly: true };
    seedOnlyData.mockReturnValue(seeded);
    appUp.mockResolvedValue({ app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000', stateDir: '/w/state' });

    // Act
    const result = await startPreview(7, { ...(pr as object), body: '' } as never);

    // Assert
    expect(result.data).toEqual(seeded);
    expect(result.pendingData).toBeUndefined();
    expect(writePreview.mock.calls[0][0]).not.toHaveProperty('preparing');
    expect(writePreview.mock.calls[0][0]).toMatchObject({ data: seeded });
    expect(saveData).toHaveBeenCalledWith(expect.objectContaining({ stateDir: '/w/state' }), seeded);
  });

  it('leaves the data for later when it needs preparing', async () => {
    // Arrange
    config.previewPrepareData = true;
    seedOnlyData.mockReturnValue(null);
    appUp.mockResolvedValue({ app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000', stateDir: '/w/state' });

    // Act
    const result = await startPreview(7, { ...(pr as object), body: '' } as never);

    // Assert
    expect(result.data).toBeUndefined();
    expect(result.pendingData).toBeTypeOf('function');
    expect(writePreview.mock.calls[0][0]).toMatchObject({ preparing: true });
  });
});

describe('the agents of a preview', () => {
  it('are one run: the one that fixes how it comes up, and the ones of its data', async () => {
    config.previewPrepareData = true;
    repairs = true;
    seedOnlyData.mockReturnValue(null);
    appUp.mockResolvedValue({ app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000', stateDir: '/w/state' });

    const result = await startPreview(7, { ...(pr as object), body: '' } as never);
    await result.pendingData!();

    expect(groups).toHaveLength(2);
    expect(groups[0]).toBe(groups[1]);
  });
});

describe('each try at bringing the app up', () => {
  const told = () => {
    const seen: string[] = [];
    const stages = {
      start: async (text: string) => void seen.push(text),
      end: async (error?: string) => void seen.push(error ?? 'ok'),
    };

    return { seen, stages };
  };

  it('is told as it starts and once the app is up', async () => {
    const { seen, stages } = told();
    appUp.mockResolvedValue({ app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000', stateDir: '/w/state' });

    await startPreview(7, pr as never, undefined, { stages });

    expect(seen).toEqual(['Levantando la aplicación con el código de `aaaaaaa`.', 'ok']);
  });

  it("leaves out the agent's own tries, which are in its transcript", async () => {
    const { seen, stages } = told();
    repairs = true;
    agent.mockImplementationOnce(async (_request: unknown, tryUp: (manifest: string) => Promise<unknown>) => tryUp('{}'));
    appUp.mockClear();
    appUp.mockResolvedValue({ app: { users: [] }, ctx: { publicPorts: {} }, baseUrl: 'http://localhost:3000', stateDir: '/w/state' });

    await startPreview(7, pr as never, undefined, { stages });

    expect(appUp).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([expect.stringContaining('Levantando la aplicación'), 'ok']);
  });

  it('says why it did not come up', async () => {
    const { seen, stages } = told();
    appUp.mockRejectedValue(new Error('El paso web no arrancó\ncon su log'));

    const failed = await startPreview(7, pr as never, undefined, { stages }).catch(() => 'failed');

    expect(failed).toBe('failed');
    expect(seen.slice(1)).toEqual([expect.stringContaining('El paso web no arrancó')]);
    expect(seen[1]).not.toContain('con su log');
  });
});
