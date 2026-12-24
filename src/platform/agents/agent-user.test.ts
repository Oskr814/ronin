import { describe, it, expect, vi, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const config = { agentUidBase: 1500 as number | null, agentHomeBase: '', agentLeasesDir: '' };
vi.mock('../config/config.js', () => ({ config }));
vi.mock('../logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
const exec = vi.fn();
vi.mock('../host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
    fs: {
      exists: (path: string) =>
        fsp.access(path).then(
          () => true,
          () => false,
        ),
    },
  }),
}));
const repo = { productRepo: 'acme/tienda', productRepoPath: '/repos/acme/tienda/repo', worktreeBasePath: '/repos/acme/tienda/ronin-worktrees' };
vi.mock('./repo-context.js', () => ({ activeRepo: () => repo }));
const other = { productRepo: 'otra/app', productRepoPath: '/repos/otra/app/repo' };
vi.mock('../config/repos.js', () => ({ loadRepos: async () => [repo, other] }));

// A fresh module each test: what it caches per process (the fence, the
// users it made) starts over.
const load = async () => {
  vi.resetModules();
  return import('./agent-user.js');
};

// No process has it any more.
const deadPid = () => spawnSync('true').pid!;

const calls = (file: string) => exec.mock.calls.filter(([f]) => f === file).map(([, args]) => args as string[]);

const savedWorktrees = process.env.WORKTREE_BASE_PATH;
beforeEach(async () => {
  vi.clearAllMocks();
  config.agentUidBase = 1500;
  const root = await fsp.mkdtemp(join(tmpdir(), 'ronin-agent-users-'));
  config.agentHomeBase = join(root, 'home');
  config.agentLeasesDir = join(root, 'leases');
  await fsp.mkdir(config.agentHomeBase);
  // The image's layout: worktrees next to each repo's clone.
  process.env.WORKTREE_BASE_PATH = '';
  exec.mockImplementation(async (file: string) => {
    if (file === 'getent') throw Object.assign(new Error('no'), { code: 2 });
    if (file === 'pgrep') throw Object.assign(new Error('none'), { code: 1 });
    return { stdout: '', stderr: '' };
  });
  return () => {
    process.env.WORKTREE_BASE_PATH = savedWorktrees;
  };
});

describe('leaseAgentUser', () => {
  it('is none without the image saying where the users go, and ronin runs the agents as itself', async () => {
    config.agentUidBase = null;
    const { leaseAgentUser, checkoutLease } = await load();

    const lease = await leaseAgentUser('fix-issue #1');

    expect(lease).toBeNull();
    expect(await checkoutLease('/repos/acme/tienda/ronin-worktrees/preview-3')).toBeNull();
    expect(exec).not.toHaveBeenCalled();
  });

  it("gives a run a user of its own, wiped and with an empty HOME, in its repo's group", async () => {
    const { leaseAgentUser, repoGroup } = await load();
    const home = join(config.agentHomeBase, 'agent-1');
    await fsp.mkdir(home);
    await fsp.writeFile(join(home, '.bashrc'), 'de otra corrida');

    const lease = (await leaseAgentUser('fix-issue #1'))!;

    expect(lease).toMatchObject({ name: 'agent-1', slot: 1, uid: 6501, gid: repoGroup('acme/tienda'), home });
    expect(await fsp.readdir(home)).toEqual([]);
    expect((await fsp.stat(home)).mode & 0o777).toBe(0o700);
    expect(calls('pkill')).toContainEqual(['-KILL', '-U', '6501']);
    expect(calls('find')).toContainEqual(['/tmp', '-xdev', '-mindepth', '1', '-uid', '6501', '-prune', '-exec', 'rm', '-rf', '--', '{}', '+']);
    expect(calls('useradd')).toEqual([['--uid', '6501', '--user-group', '--no-create-home', '--home-dir', home, '--shell', '/bin/bash', 'agent-1']]);
    expect(calls('chown')).toContainEqual([`6501:${lease.gid}`, home]);
    expect(exec).toHaveBeenCalledWith(
      'git',
      ['config', '--global', 'safe.directory', '*'],
      expect.objectContaining({ uid: 6501, gid: lease.gid, env: expect.objectContaining({ HOME: home }) }),
    );
  });

  it("closes every repo to the other repos' runs, each to a group of its own", async () => {
    const { leaseAgentUser, repoGroup } = await load();

    await leaseAgentUser('fix-issue #1');
    await leaseAgentUser('fix-issue #2');

    expect(repoGroup('acme/tienda')).not.toBe(repoGroup('otra/app'));
    expect(repoGroup('Acme/Tienda')).toBe(repoGroup('acme/tienda'));
    expect(calls('chgrp')).toEqual([
      [String(repoGroup('acme/tienda')), '/repos/acme/tienda'],
      [String(repoGroup('otra/app')), '/repos/otra/app'],
    ]);
    expect(calls('chmod')).toContainEqual(['750', '/repos/acme/tienda']);
    expect(calls('chmod')).toContainEqual(['750', '/repos/otra/app']);
  });

  it('never gives one user to two runs at the same time', async () => {
    const { leaseAgentUser } = await load();

    const leases = await Promise.all(Array.from({ length: 6 }, (_, i) => leaseAgentUser(`run ${i}`)));

    expect(new Set(leases.map((l) => l!.uid)).size).toBe(6);
    expect((await fsp.readdir(config.agentLeasesDir)).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('leaves a lease whose holder is alive, and takes over one whose holder is gone', async () => {
    const { leaseAgentUser, repoGroup } = await load();
    const held = (await leaseAgentUser('preview data'))!;
    await fsp.mkdir(config.agentLeasesDir, { recursive: true });
    await fsp.writeFile(
      join(config.agentLeasesDir, '2'),
      JSON.stringify({
        id: 'muerta',
        slot: 2,
        uid: 6502,
        gid: repoGroup('acme/tienda'),
        name: 'agent-2',
        home: '',
        purpose: 'x',
        pid: deadPid(),
        start: null,
        at: Date.now(),
      }),
    );
    exec.mockClear();

    const next = (await leaseAgentUser('fix-issue #3'))!;

    expect(held.slot).toBe(1);
    expect(next.slot).toBe(2);
    expect(JSON.parse(await fsp.readFile(join(config.agentLeasesDir, '2'), 'utf8')).id).toBe(next.id);
    // Wiped before it's handed out: what the gone holder left goes.
    expect(calls('pkill')).toEqual([['-KILL', '-U', '6502']]);
    expect(calls('find').every((args) => args.includes('6502'))).toBe(true);
  });

  it("keeps a checkout's user while the checkout is there, even once whoever leased it is gone", async () => {
    const { leaseAgentUser } = await load();
    const checkout = await fsp.mkdtemp(join(tmpdir(), 'ronin-preview-'));
    const lease = (await leaseAgentUser('preview PR #3', { checkout }))!;
    const file = join(config.agentLeasesDir, String(lease.slot));
    await fsp.writeFile(file, JSON.stringify({ ...JSON.parse(await fsp.readFile(file, 'utf8')), pid: deadPid(), at: 0 }));

    const whileThere = (await leaseAgentUser('fix-issue #4'))!;
    await fsp.rm(checkout, { recursive: true });
    const onceGone = (await leaseAgentUser('fix-issue #5'))!;

    expect(whileThere.slot).not.toBe(lease.slot);
    expect(onceGone.slot).toBe(lease.slot);
  });

  it('never hands out a user it could not wipe', async () => {
    const { leaseAgentUser } = await load();
    exec.mockImplementation(async (file: string, args: string[]) => {
      if (file === 'getent') throw Object.assign(new Error('no'), { code: 2 });
      if (file === 'pgrep') throw Object.assign(new Error('none'), { code: 1 });
      if (file === 'find' && args.includes('6501')) throw new Error('rm: no se pudo borrar');
      return { stdout: '', stderr: '' };
    });

    const lease = (await leaseAgentUser('fix-issue #1'))!;

    expect(lease.slot).toBe(2);
    expect(await fsp.readdir(config.agentLeasesDir)).toEqual(['2']);
  });

  it('refuses a slot whose uid another user already has', async () => {
    const { leaseAgentUser } = await load();
    exec.mockImplementation(async (file: string, args: string[]) => {
      if (file === 'getent') {
        if (args[1] === '6501') return { stdout: 'otro:x:6501:6501::/home/otro:/bin/sh\n', stderr: '' };
        throw Object.assign(new Error('no'), { code: 2 });
      }
      if (file === 'pgrep') throw Object.assign(new Error('none'), { code: 1 });
      return { stdout: '', stderr: '' };
    });

    const lease = (await leaseAgentUser('fix-issue #1'))!;

    expect(lease.name).toBe('agent-2');
  });
});

describe('releaseAgentUser', () => {
  it('kills its processes, deletes what it left and frees the slot', async () => {
    const { leaseAgentUser, releaseAgentUser } = await load();
    const lease = (await leaseAgentUser('fix-issue #1'))!;
    await fsp.writeFile(join(lease.home, '.gitconfig'), '[core]');
    exec.mockClear();

    await releaseAgentUser(lease);

    expect(calls('pkill')).toEqual([['-KILL', '-U', '6501']]);
    expect(calls('find')).toContainEqual(['/tmp', '-xdev', '-mindepth', '1', '-uid', '6501', '-prune', '-exec', 'rm', '-rf', '--', '{}', '+']);
    expect(
      await fsp.access(lease.home).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(await fsp.readdir(config.agentLeasesDir)).toEqual([]);
  });

  it("does nothing a second time, when the slot may be someone else's", async () => {
    const { leaseAgentUser, releaseAgentUser } = await load();
    const first = (await leaseAgentUser('fix-issue #1'))!;
    await releaseAgentUser(first);
    const second = (await leaseAgentUser('fix-issue #2'))!;
    exec.mockClear();

    await releaseAgentUser(first);

    expect(second.slot).toBe(first.slot);
    expect(exec).not.toHaveBeenCalled();
    expect(await fsp.readdir(config.agentLeasesDir)).toEqual([String(second.slot)]);
  });
});

describe('checkoutLease', () => {
  it("finds a checkout's user from another process, and lets it go with the checkout", async () => {
    const { leaseAgentUser, checkoutLease, releaseCheckout } = await load();
    const checkout = await fsp.mkdtemp(join(tmpdir(), 'ronin-app-'));
    const lease = (await leaseAgentUser('app tienda', { checkout }))!;
    const fresh = await load();

    const found = await fresh.checkoutLease(checkout);
    await releaseCheckout(checkout);

    expect(found).toMatchObject({ id: lease.id, uid: lease.uid, gid: lease.gid, checkout });
    expect(await checkoutLease(checkout)).toBeNull();
    expect(await fsp.readdir(config.agentLeasesDir)).toEqual([]);
  });

  it("wipes what an earlier holder of the uid left in another container the first time it's used there, without killing the holder's processes", async () => {
    const { leaseAgentUser } = await load();
    const checkout = await fsp.mkdtemp(join(tmpdir(), 'ronin-preview-'));
    const lease = (await leaseAgentUser('preview PR #3', { checkout }))!;
    // The other container: its own marker says nothing of this lease.
    await fsp.rm(join(config.agentHomeBase, '.ronin-agent-users', String(lease.slot)));
    await fsp.writeFile(join(lease.home, '.bashrc'), 'de otro préstamo');
    exec.mockClear();
    const other = await load();

    const found = (await other.checkoutLease(checkout))!;

    expect(found.id).toBe(lease.id);
    expect(await fsp.readdir(lease.home)).toEqual([]);
    expect(calls('find').length).toBeGreaterThan(0);
    expect(calls('pkill')).toEqual([]);
  });
});
