import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
const repo = { productRepo: 'acme/tienda', productRepoPath: '/repo', worktreeBasePath: '/wt' };
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo }));
let nextPort = 41000;
const leasedCloneAt = vi.fn();
const removeWorktreeDir = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  getFreePort: async () => nextPort++,
  leasedCloneAt: (...args: unknown[]) => leasedCloneAt(...args),
  removeWorktreeDir: (...args: unknown[]) => removeWorktreeDir(...args),
}));
// The leases themselves are agent-user.test.ts's: here, who holds which
// checkout.
const leases = new Map<string, object>();
const releaseCheckout = vi.fn(async (dir: string) => {
  leases.delete(dir);
});
vi.mock('@platform/agents/agent-user.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentUsersOn: () => true,
  checkoutLease: async (dir: string) => leases.get(dir) ?? null,
  releaseCheckout: (dir: string) => releaseCheckout(dir),
}));

const exec = vi.fn();
const runLogged = vi.fn();
const startLogged = vi.fn();
const stopGroup = vi.fn();
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    fs: {
      readFile: (path: string, encoding?: 'utf8') => fsp.readFile(path, encoding ?? null),
      writeFile: (path: string, data: string) => fsp.writeFile(path, data),
      appendFile: (path: string, data: string) => fsp.appendFile(path, data),
      mkdir: async (path: string, opts?: { recursive?: boolean; mode?: number }) => {
        await fsp.mkdir(path, opts);
      },
      rm: (path: string, opts?: { recursive?: boolean; force?: boolean }) => fsp.rm(path, opts),
      exists: (path: string) =>
        fsp.access(path).then(
          () => true,
          () => false,
        ),
    },
    exec: (...args: unknown[]) => exec(...args),
    runLogged: (...args: unknown[]) => runLogged(...args),
    startLogged: (...args: unknown[]) => startLogged(...args),
    stopGroup: (...args: unknown[]) => stopGroup(...args),
  }),
}));

const { appDown, appRerun, appUp, checkoutAgent, ensureAppWorktree, removeAppCheckout, removeAppState, stepsToResume } =
  await import('@domains/runtime/app.js');

const manifest = JSON.stringify({
  apps: {
    tienda: {
      path: 'apps/tienda',
      compose: { files: ['compose.dev.yml'] },
      steps: [
        { compose: 'up' },
        { run: 'pnpm install' },
        { run: '{{compose}} exec -T db psql -f /seed.sql' },
        { name: 'web', start: 'vite --port {{port.web}}' },
      ],
      baseUrl: 'http://127.0.0.1:{{port.web}}',
      users: [{ role: 'Admin', username: 'admin@ejemplo.com', password: 'clave' }],
      login: [{ goto: '/login' }],
    },
  },
});

const agent = { name: 'agent-acme', uid: 1600, gid: 1700, home: '/home/agent-acme' };

let worktrees: string;
let dir: string;
beforeEach(async () => {
  vi.clearAllMocks();
  leases.clear();
  worktrees = await mkdtemp(join(tmpdir(), 'ronin-app-'));
  repo.worktreeBasePath = worktrees;
  dir = join(worktrees, 'agent-prototype-portal-p-3');
  await fsp.mkdir(dir);
  exec.mockResolvedValue({ stdout: JSON.stringify({ services: { db: { image: 'postgres' } } }), stderr: '' });
  startLogged.mockReturnValue(4242);
  vi.stubGlobal('fetch', async () => ({ status: 200 }));
  vi.stubEnv('ANTHROPIC_API_KEY', 'secreto');
  return () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  };
});

describe("a compose service's variables from the manifest", () => {
  const withEnv = (env: Record<string, string>) => {
    const parsed = JSON.parse(manifest);
    parsed.apps.tienda.compose.env = { web: env };
    return JSON.stringify(parsed);
  };
  const written = async () => JSON.parse(await fsp.readFile(join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json'), 'utf8')).services.web;

  beforeEach(() => {
    const web = { build: { context: dir }, environment: { API_URL: 'http://localhost:5001/api', MODE: 'dev' }, ports: [{ target: 5000 }] };
    exec.mockResolvedValue({ stdout: JSON.stringify({ services: { db: { image: 'postgres' }, web } }), stderr: '' });
  });

  it("replaces the compose's own with the public URL of the port ronin gave it", async () => {
    const text = withEnv({ API_URL: 'http://127.0.0.1:{{ports.web.5000}}/api', PRICE: 'US$5' });

    await appUp(dir, 'tienda', { manifest: text, as: agent, publicHost: 'preview.localhost', publicScheme: 'http', publicPort: async () => 20001 });

    expect((await written()).environment).toEqual({ API_URL: 'http://preview.localhost:20001/api', MODE: 'dev', PRICE: 'US$$5' });
  });

  it("gives way to a person's variable when it's fixed, not when ronin fills it in", async () => {
    const text = withEnv({ API_URL: '{{public.ports.web.5000}}/api', MODE: 'preview' });

    await appUp(dir, 'tienda', { manifest: text, as: agent, vars: { API_URL: 'http://otra', MODE: 'prueba' } });

    const { environment } = await written();
    expect(environment.API_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api$/);
    expect(environment.MODE).toBe('${RONIN_APP_VAR_MODE-}');
  });

  it('refuses a service the compose does not have', async () => {
    const text = withEnv({}).replace('"web":{}', '"otro":{"A":"b"}');

    await expect(appUp(dir, 'tienda', { manifest: text, as: agent })).rejects.toThrow(/no tiene el servicio "otro"/);
  });
});

describe("an app on the agent's checkout", () => {
  it('keeps its state out of the checkout, where the agent cannot write it', async () => {
    const session = await appUp(dir, 'tienda', { manifest, as: agent });
    const outside = join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3');
    expect(session.stateDir).toBe(outside);
    expect(JSON.parse(await fsp.readFile(join(outside, 'state.json'), 'utf8'))).toMatchObject({ processes: [{ name: 'web', pid: 4242 }], as: agent });
    expect((await fsp.stat(outside)).mode & 0o777).toBe(0o700);
    expect(
      await fsp.access(join(dir, '.ronin-app')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    // ronin runs no git in it.
    expect(exec.mock.calls.filter(([file]) => file === 'git')).toEqual([]);
  });

  it("runs the app's code as the agent, with nothing of ronin's environment, and only the stack's steps as ronin", async () => {
    await appUp(dir, 'tienda', { manifest, as: agent });
    const install = runLogged.mock.calls.find(([command]) => command === 'pnpm install')![1];
    expect(install).toMatchObject({ cwd: dir, uid: 1600, gid: 1700, env: { HOME: '/home/agent-acme', CI: 'true', RONIN_APP_PROCESS: '1' } });
    expect(install.env.ANTHROPIC_API_KEY).toBeUndefined();
    const [seed, asRonin] = runLogged.mock.calls.find(([command]) => command.includes('psql'))!;
    expect(seed).toBe(
      `'docker' 'compose' '-p' 'ronin-app-acme-tienda-tienda' '-f' '${join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json')}' 'exec' '-T' 'db' 'psql' '-f' '/seed.sql'`,
    );
    expect(asRonin.uid).toBeUndefined();
    const [, web] = startLogged.mock.calls[0];
    expect(web).toMatchObject({ uid: 1600, gid: 1700, env: { HOME: '/home/agent-acme' } });
    expect(web.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("gives a person's variables to its processes and its stack, and writes none of their values (#1162)", async () => {
    // Arrange
    const value = 'valor-reconocible-7f3a9';
    exec.mockImplementation(async (_file: string, args: string[], opts: { env: Record<string, string> }) => ({
      stdout: args.includes('config') ? JSON.stringify({ services: { api: { build: { context: dir }, environment: { KEY: opts.env.API_TOKEN } } } }) : '',
      stderr: '',
    }));

    // Act
    await appUp(dir, 'tienda', { manifest, as: agent, vars: { API_TOKEN: value } });

    // Assert: a group apart from the agents', who can't read their environment then.
    const ran = (says: string) => runLogged.mock.calls.find(([command]) => command.includes(says))![1];
    expect(ran('pnpm install')).toMatchObject({ uid: 1600, gid: 21600, groups: [agent.gid], env: { API_TOKEN: value } });
    expect(startLogged.mock.calls[0]![1]).toMatchObject({ uid: 1600, gid: 21600, groups: [agent.gid], env: { API_TOKEN: value } });
    expect(ran('up -d --build').env).toMatchObject({ RONIN_APP_VAR_API_TOKEN: value });
    expect(ran('psql').env.API_TOKEN).toBeUndefined();
    const outside = join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3');
    const written = await Promise.all((await fsp.readdir(outside)).map((name) => fsp.readFile(join(outside, name), 'utf8')));
    expect(written.join()).not.toContain(value);
    expect(written.join()).toContain('${RONIN_APP_VAR_API_TOKEN-}');
    expect(JSON.stringify([exec.mock.calls, runLogged.mock.calls.map(([command]) => command)])).not.toContain(value);
  });

  it('runs again on the same ports with other variables', async () => {
    // Arrange
    exec.mockResolvedValue({
      stdout: JSON.stringify({ services: { api: { build: { context: dir }, ports: [{ target: 80, published: '80' }] } } }),
      stderr: '',
    });
    const session = await appUp(dir, 'tienda', { manifest, as: agent, vars: { OLD: 'anterior' } });

    // Act
    await appRerun(dir, session.app, stepsToResume(session.app, []), { NEW: 'nuevo-valor' });

    // Assert
    const compose = JSON.parse(await fsp.readFile(join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json'), 'utf8'));
    expect(compose.services.api.environment).toEqual({ NEW: '${RONIN_APP_VAR_NEW-}' });
    expect(compose.services.api.ports[0].published).toBe(String(session.ctx.ports.api!['80']));
    expect(stopGroup).toHaveBeenCalledWith(4242);
    expect(startLogged.mock.calls.at(-1)![1].env).toMatchObject({ NEW: 'nuevo-valor' });
    expect(startLogged.mock.calls.at(-1)![1].env.OLD).toBeUndefined();
  });

  it('tells how long each step took, and the wait for its URL', async () => {
    const session = await appUp(dir, 'tienda', { manifest, as: agent });

    const steps = session.steps?.map(({ step, outcome }) => [step, outcome]);

    expect(steps).toEqual([
      ['compose', 'ran'],
      ['pnpm install', 'ran'],
      ['{{compose}} exec -T db psql -f /seed.sql', 'ran'],
      ['web', 'ran'],
      ['baseUrl', 'ran'],
    ]);
    expect(session.steps?.every((s) => s.ms >= 0)).toBe(true);
  });

  it('does not bring up a stack that reaches beyond the checkout', async () => {
    exec.mockResolvedValue({ stdout: JSON.stringify({ services: { db: { image: 'postgres', volumes: [{ type: 'bind', source: '/data' }] } } }), stderr: '' });
    await expect(appUp(dir, 'tienda', { manifest, as: agent })).rejects.toThrow('db: monta /data, fuera del checkout');
    expect(runLogged).not.toHaveBeenCalled();
  });

  it('never reads a state the agent left in the checkout', async () => {
    await appUp(dir, 'tienda', { manifest, as: agent });
    await fsp.mkdir(join(dir, '.ronin-app'));
    await fsp.writeFile(join(dir, '.ronin-app', 'state.json'), JSON.stringify({ appName: 'tienda', project: 'otro', processes: [{ name: 'x', pid: 1 }] }));

    await appDown(dir);

    expect(stopGroup.mock.calls).toEqual([[4242]]);
    expect(exec).toHaveBeenLastCalledWith(
      'docker',
      [
        'compose',
        '-p',
        'ronin-app-acme-tienda-tienda',
        '-f',
        join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3', 'compose.json'),
        'down',
        '--volumes',
        '--remove-orphans',
      ],
      expect.anything(),
    );

    await removeAppState(dir);
    expect(
      await fsp.access(join(worktrees, '.ronin-app', 'agent-prototype-portal-p-3')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });
});

describe("an app checkout's own user", () => {
  const clone = async (path: string) => {
    await fsp.mkdir(join(path, '.git'), { recursive: true });
    await fsp.writeFile(join(path, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  };

  it('is the lease that holds the checkout, and nothing runs in a clone no lease holds', async () => {
    const leased = join(worktrees, 'app-tienda');
    await clone(leased);
    leases.set(leased, agent);
    const orphan = join(worktrees, 'preview-pr-7');
    await clone(orphan);

    const owner = await checkoutAgent(leased);
    const ronins = await checkoutAgent(dir);

    expect(owner).toBe(agent);
    expect(ronins).toBeNull();
    await expect(checkoutAgent(orphan)).rejects.toThrow('sin usuario');
  });

  it('goes with the checkout', async () => {
    await clone(dir);
    leases.set(dir, agent);

    await removeAppCheckout(dir, 'stopPreview');

    expect(
      await fsp.access(dir).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(releaseCheckout).toHaveBeenCalledWith(dir);
  });

  it("clones an exploration's app with a user of its own, and moves it with that user's git the next time", async () => {
    exec.mockResolvedValue({ stdout: 'abc123\n', stderr: '' });
    const app = join(worktrees, 'app-tienda');
    leasedCloneAt.mockImplementation(async (path: string) => {
      await clone(path);
      leases.set(path, agent);
      return agent;
    });

    await ensureAppWorktree('tienda');
    await ensureAppWorktree('tienda');

    expect(leasedCloneAt.mock.calls).toEqual([[app, 'abc123', 'app tienda']]);
    expect(exec).toHaveBeenCalledWith('git', ['checkout', '--detach', '--force', 'abc123'], expect.objectContaining({ cwd: app, uid: 1600, gid: 1700 }));
  });

  it('makes a clone no lease holds again, with a new user', async () => {
    exec.mockResolvedValue({ stdout: 'abc123\n', stderr: '' });
    const app = join(worktrees, 'app-tienda');
    await clone(app);
    await fsp.writeFile(join(app, '.git', 'hooks'), 'de antes');
    leasedCloneAt.mockImplementation(async (path: string) => {
      await fsp.mkdir(path, { recursive: true });
      return agent;
    });

    await ensureAppWorktree('tienda');

    expect(leasedCloneAt).toHaveBeenCalledWith(app, 'abc123', 'app tienda');
    expect(
      await fsp.access(join(app, '.git')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(exec.mock.calls.filter(([file, args]) => file === 'git' && args[0] === 'checkout')).toEqual([]);
  });
});
