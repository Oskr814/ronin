import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
const runLogged = vi.fn();
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
    runLogged: (...args: unknown[]) => runLogged(...args),
  }),
}));
vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/wt' }),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: () => {}, error: () => {} } }));

const { appSnapshot, pruneSnapshots, snapshotKey, snapshotSkips } = await import('../app/snapshot.js');
import type { AppDefinition, AppStep } from '../types.js';

const steps: AppStep[] = [
  { name: 'deps', run: 'pnpm install' },
  { compose: 'up' },
  { name: 'migrate', run: '{{compose}} exec -T api pnpm migrate' },
  { name: 'db', wait: 'http://127.0.0.1:{{ports.api.3000}}/health' },
  { name: 'seed', run: '{{compose}} exec -T api pnpm seed' },
  { name: 'build', run: 'pnpm build' },
  { name: 'demo', run: '{{compose}} exec -T api pnpm demo' },
  { name: 'web', start: 'pnpm dev --port {{port.web}}' },
];

const app: AppDefinition = {
  path: 'apps/web',
  compose: { files: ['docker-compose.yml'] },
  steps,
  baseUrl: 'http://127.0.0.1:{{port.web}}',
  users: [{ role: 'Ventas', username: 'persona@gmail.com', password: 'x' }],
  login: [{ goto: '/login' }],
  viewports: { desktop: { width: 1, height: 1 }, mobile: { width: 1, height: 1 } },
  seedPaths: ['db'],
  snapshot: { after: 'seed', services: ['db'] },
};

const run = {
  appName: 'web',
  dir: '/c',
  state: { appName: 'web', project: 'ronin-app-northwind-shoppingcart-web-pr-7', composeFile: '/s/compose.json', processes: [] },
  logFile: '/s/up.log',
  sha: 'abc123',
};

interface FakeVolume {
  Name: string;
  Labels: Record<string, string>;
}

let volumes: FakeVolume[];
let failCopy: boolean;

const OF = 'northwind-shoppingcart-web';
const MOUNTS = [
  { Type: 'volume', Name: 'anon0', Destination: '/var/lib/postgresql/data' },
  { Type: 'bind', Source: '/c/init', Destination: '/docker-entrypoint-initdb.d' },
  { Type: 'volume', Name: 'pr7_backups', Destination: '/backups' },
];

function fakeDocker(args: string[]): { stdout: string } {
  if (args[0] === 'ls-tree') return { stdout: '100644 blob b1\tdb/seed.sql\n100644 blob b2\tsrc/app.ts\n' };
  if (args.includes('ps')) return { stdout: 'cid\n' };
  if (args[0] === 'inspect') return { stdout: JSON.stringify([{ Image: 'sha256:pg', Mounts: MOUNTS }]) };
  if (args[0] === 'volume' && args[1] === 'ls') {
    const filter = args[args.length - 1].replace(/^label=/, '');
    const [label, value] = filter.split('=');
    return {
      stdout: volumes
        .filter((v) => label in v.Labels && (value === undefined || v.Labels[label] === value))
        .map((v) => `${v.Name}\n`)
        .join(''),
    };
  }
  if (args[0] === 'volume' && args[1] === 'inspect') return { stdout: JSON.stringify(volumes.filter((v) => args.includes(v.Name))) };
  if (args[0] === 'volume' && args[1] === 'create') {
    const Labels = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '--label' ? [a.split(/=(.*)/s).slice(0, 2)] : [])));
    volumes.push({ Name: args[args.length - 1], Labels });
  }
  if (args[0] === 'volume' && args[1] === 'rm') volumes = volumes.filter((v) => v.Name !== args[2]);
  if (args[0] === 'run' && failCopy) throw new Error('cp: not found');
  return { stdout: '' };
}

const dockerCalls = () => exec.mock.calls.filter(([file]) => file === 'docker').map(([, args]) => args as string[]);
const copies = () => dockerCalls().filter((args) => args[0] === 'run');

function keyOfRun(): string {
  return snapshotKey(app, [{ path: 'db/seed.sql', blob: 'b1' }], { db: 'sha256:pg' });
}

function savedCopy(key: string, created = '2026-12-01T00:00:00.000Z'): void {
  const labels = { 'ronin.snapshot': OF, 'ronin.snapshot.key': key, 'ronin.snapshot.created': created };
  volumes.push(
    { Name: 'snap-a', Labels: { ...labels, 'ronin.snapshot.service': 'db', 'ronin.snapshot.destination': '/backups' } },
    { Name: 'snap-b', Labels: { ...labels, 'ronin.snapshot.service': 'db', 'ronin.snapshot.destination': '/var/lib/postgresql/data' } },
    { Name: 'snap-ok', Labels: { ...labels, 'ronin.snapshot.complete': '1' } },
  );
}

beforeEach(() => {
  volumes = [];
  failCopy = false;
  exec.mockReset();
  runLogged.mockReset();
  exec.mockImplementation(async (file: string, args: string[]) => fakeDocker(file === 'git' ? [args[0]] : args));
});

describe('snapshotKey', () => {
  it('changes with the manifest, the seed files and the images, not with their order', () => {
    const seeds = [
      { path: 'db/a.sql', blob: '1' },
      { path: 'db/b.sql', blob: '2' },
    ];
    const key = snapshotKey(app, seeds, { db: 'sha256:pg', cache: 'sha256:redis' });

    const reordered = snapshotKey(app, [...seeds].reverse(), { cache: 'sha256:redis', db: 'sha256:pg' });
    const otherSeed = snapshotKey(app, [{ path: 'db/a.sql', blob: '9' }, seeds[1]], { db: 'sha256:pg', cache: 'sha256:redis' });
    const otherImage = snapshotKey(app, seeds, { db: 'sha256:pg17', cache: 'sha256:redis' });
    const otherManifest = snapshotKey({ ...app, seedPaths: ['db', 'migrations'] }, seeds, { db: 'sha256:pg', cache: 'sha256:redis' });

    expect(reordered).toBe(key);
    expect(new Set([key, otherSeed, otherImage, otherManifest]).size).toBe(4);
  });
});

describe('snapshotSkips', () => {
  it('skips only the steps that load data through the stack, from compose up to `after`', () => {
    const skipped = snapshotSkips(app);

    expect(skipped.map((s) => ('name' in s ? s.name : 'compose'))).toEqual(['migrate', 'seed']);
  });

  it('skips nothing without a snapshot', () => {
    expect(snapshotSkips({ ...app, snapshot: undefined })).toEqual([]);
  });
});

describe('appSnapshot', () => {
  it('is only for an app with a snapshot and a compose stack', () => {
    expect(appSnapshot({ ...app, snapshot: undefined }, run)).toBeNull();
    expect(appSnapshot({ ...app, compose: undefined }, run)).toBeNull();
  });

  it('without a copy for its key, runs every step and saves one after `after`', async () => {
    const hooks = appSnapshot(app, run)!;

    const skips = [];
    for (const step of steps) {
      skips.push(await hooks.before(step));
      await hooks.after(step);
    }

    expect(skips.every((skipped) => !skipped)).toBe(true);
    expect(runLogged.mock.calls[0][0]).toBe('docker compose -p ronin-app-northwind-shoppingcart-web-pr-7 -f /s/compose.json create --build db');
    const key12 = keyOfRun().slice(0, 12);
    expect(volumes.map((v) => v.Name)).toEqual([`ronin-snap-${OF}-${key12}-db-0`, `ronin-snap-${OF}-${key12}-db-1`, `ronin-snap-${OF}-${key12}-ok`]);
    expect(volumes[0].Labels).toMatchObject({ 'ronin.snapshot': OF, 'ronin.snapshot.key': keyOfRun(), 'ronin.snapshot.destination': '/backups' });
    expect(volumes[2].Labels['ronin.snapshot.complete']).toBe('1');
    expect(copies()).toEqual([
      [
        'run',
        '--rm',
        '--network',
        'none',
        '-u',
        '0',
        '--entrypoint',
        'cp',
        '-v',
        'pr7_backups:/from',
        '-v',
        `ronin-snap-${OF}-${key12}-db-0:/to`,
        'sha256:pg',
        '-a',
        '/from/.',
        '/to/',
      ],
      [
        'run',
        '--rm',
        '--network',
        'none',
        '-u',
        '0',
        '--entrypoint',
        'cp',
        '-v',
        'anon0:/from',
        '-v',
        `ronin-snap-${OF}-${key12}-db-1:/to`,
        'sha256:pg',
        '-a',
        '/from/.',
        '/to/',
      ],
    ]);
    const order = dockerCalls().map((args) => args.find((a) => ['stop', 'run', 'up'].includes(a)));
    expect(order.filter(Boolean)).toEqual(['stop', 'run', 'run', 'up']);
  });

  it('with a copy for its key, restores it into the matching volumes and skips the steps that load data', async () => {
    savedCopy(keyOfRun());
    const hooks = appSnapshot(app, run)!;

    const skipped: string[] = [];
    for (const step of steps) {
      if (await hooks.before(step)) skipped.push('name' in step ? (step.name as string) : 'compose');
      await hooks.after(step);
    }

    expect(skipped).toEqual(['migrate', 'seed']);
    expect(copies().map((args) => [args[9], args[11]])).toEqual([
      ['snap-a:/from', 'pr7_backups:/to'],
      ['snap-b:/from', 'anon0:/to'],
    ]);
    expect(dockerCalls().some((args) => args.includes('stop'))).toBe(false);
  });

  it('ignores a copy that never finished', async () => {
    savedCopy(keyOfRun());
    volumes = volumes.filter((v) => v.Name !== 'snap-ok');
    const hooks = appSnapshot(app, run)!;

    await hooks.before({ compose: 'up' });

    expect(await hooks.before(steps[4])).toBe(false);
    expect(copies()).toEqual([]);
  });

  it('when restoring fails, takes the stack down and loads the data from scratch', async () => {
    savedCopy(keyOfRun());
    failCopy = true;
    const hooks = appSnapshot(app, run)!;

    await hooks.before({ compose: 'up' });

    expect(dockerCalls().some((args) => args.includes('down') && args.includes('--volumes'))).toBe(true);
    expect(await hooks.before(steps[4])).toBe(false);
  });

  it('when saving fails, removes what it copied, starts the services again and lets the app go on', async () => {
    const hooks = appSnapshot(app, run)!;
    await hooks.before({ compose: 'up' });
    failCopy = true;

    await hooks.after(steps[4]);

    expect(volumes).toEqual([]);
    expect(dockerCalls()).toContainEqual([
      ...['compose', '-p', run.state.project, '-f', '/s/compose.json'],
      ...['up', '-d', '--wait', '--no-deps', '--no-recreate', '--no-build', '--wait-timeout', '300', 'db'],
    ]);
  });

  it('leaves a key another preview is already saving alone', async () => {
    const hooks = appSnapshot(app, run)!;
    await hooks.before({ compose: 'up' });
    volumes.push({ Name: 'saving', Labels: { 'ronin.snapshot': OF, 'ronin.snapshot.key': keyOfRun(), 'ronin.snapshot.created': new Date().toISOString() } });

    await hooks.after(steps[4]);

    expect(dockerCalls().some((args) => args.includes('stop'))).toBe(false);
    expect(volumes.map((v) => v.Name)).toEqual(['saving']);
  });
});

describe('pruneSnapshots', () => {
  it('keeps the two newest whole copies of each app, and an unfinished one only while it can still be saving', async () => {
    const now = Date.parse('2026-12-15T12:00:00.000Z');
    const copy = (of: string, key: string, created: string, complete: boolean) => {
      const labels = { 'ronin.snapshot': of, 'ronin.snapshot.key': key, 'ronin.snapshot.created': created };
      volumes.push({ Name: `${of}-${key}-db-0`, Labels: labels });
      if (complete) volumes.push({ Name: `${of}-${key}-ok`, Labels: { ...labels, 'ronin.snapshot.complete': '1' } });
    };
    copy('web', 'k1', '2026-12-10T00:00:00.000Z', true);
    copy('web', 'k2', '2026-12-12T00:00:00.000Z', true);
    copy('web', 'k3', '2026-12-14T00:00:00.000Z', true);
    copy('web', 'k4', '2026-12-15T11:50:00.000Z', false);
    copy('web', 'k5', '2026-12-15T08:00:00.000Z', false);
    copy('admin', 'k6', '2026-12-01T00:00:00.000Z', true);

    const removed = await pruneSnapshots(undefined, now);

    expect(removed).toBe(2);
    expect(volumes.map((v) => v.Name)).toEqual(['web-k2-db-0', 'web-k2-ok', 'web-k3-db-0', 'web-k3-ok', 'web-k4-db-0', 'admin-k6-db-0', 'admin-k6-ok']);
  });
});
