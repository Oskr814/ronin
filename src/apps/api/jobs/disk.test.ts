import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
const rm = vi.fn();
const tree: Record<string, string[]> = {};
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
    fs: {
      readdir: async (path: string) => {
        if (!tree[path]) throw new Error(`ENOENT ${path}`);
        return tree[path].map((name) => ({ name, isDirectory: () => true, isFile: () => false }));
      },
      exists: async (path: string) => Boolean(tree[path]),
      rm: (...args: unknown[]) => rm(...args),
    },
  }),
}));
vi.mock('@platform/config/config.js', () => ({ config: { dockerBuildCacheGb: 5 } }));

const { pruneDocker, pruneOrphanWorktrees, reclaimed } = await import('./disk.js');

const entry = (path: string) => ({ productRepo: 'x/y', productRepoPath: path }) as never;

beforeEach(() => {
  exec.mockReset();
  rm.mockReset();
  for (const key of Object.keys(tree)) delete tree[key];
  delete process.env.WORKTREE_BASE_PATH;
});

describe('pruneDocker', () => {
  it("does nothing on a Docker that isn't ronin's own", async () => {
    const done = await pruneDocker({ dockerHost: '' });

    expect(done).toEqual([]);
    expect(exec).not.toHaveBeenCalled();
  });

  it("removes the run services' leftover images, the untagged ones, and trims the build cache", async () => {
    exec.mockImplementation(async (_cmd: string, args: string[]) => {
      if (args[0] === 'images')
        return { stdout: 'ronin-svc-1a2b3c4d-api:latest\nronin-svc-9f8e7d6c-web:latest\npostgres:16\nronin-app-acme-tienda-web-web:latest\n' };
      if (args[0] === 'rmi' && args[1].startsWith('ronin-svc-9f8e')) throw new Error('image is being used by a container');
      if (args[0] === 'image') return { stdout: 'Total reclaimed space: 0B\n' };
      if (args[0] === 'builder') return { stdout: 'ID\tRECLAIMABLE\nabc\t1GB\nTotal:\t2.5GB\n' };
      return { stdout: '' };
    });

    const done = await pruneDocker({ dockerHost: 'tcp://localhost:2376', cacheGb: 3 });

    const rmis = exec.mock.calls.filter(([, args]) => args[0] === 'rmi').map(([, args]) => args[1]);
    expect(rmis).toEqual(['ronin-svc-1a2b3c4d-api:latest', 'ronin-svc-9f8e7d6c-web:latest']);
    expect(exec).toHaveBeenCalledWith('docker', ['builder', 'prune', '-f', '--max-used-space', '3gb']);
    expect(done).toEqual(['1 imagen(es) de servicios de corridas', 'caché de builds hasta 3 GB (2.5GB)']);
  });
});

describe('reclaimed', () => {
  it('reads what a prune freed, and nothing when it freed nothing', () => {
    expect(reclaimed('Deleted: sha256:abc\nTotal reclaimed space: 1.2GB\n')).toBe('1.2GB');
    expect(reclaimed('Total:\t640MB')).toBe('640MB');
    expect(reclaimed('Total reclaimed space: 0B')).toBeNull();
    expect(reclaimed('')).toBeNull();
  });
});

describe('pruneOrphanWorktrees', () => {
  it("removes the worktrees of a repo that's no longer attended, and keeps its clone", async () => {
    tree['/repos'] = ['acme', 'otra'];
    tree['/repos/acme'] = ['tienda', 'vieja'];
    tree['/repos/otra'] = ['sin-worktrees'];
    tree['/repos/acme/tienda/ronin-worktrees'] = [];
    tree['/repos/acme/vieja/ronin-worktrees'] = [];
    exec.mockResolvedValue({ stdout: '' });

    const removed = await pruneOrphanWorktrees([entry('/repos/acme/tienda/repo/')], '/repos');

    expect(removed).toEqual(['acme/vieja']);
    expect(rm).toHaveBeenCalledTimes(1);
    expect(rm).toHaveBeenCalledWith('/repos/acme/vieja/ronin-worktrees', { recursive: true, force: true });
    expect(exec).toHaveBeenCalledWith('git', ['worktree', 'prune'], { cwd: '/repos/acme/vieja/repo' });
  });

  it('does nothing without RONIN_REPOS_DIR, or when WORKTREE_BASE_PATH puts the worktrees elsewhere', async () => {
    tree['/repos'] = ['acme'];
    tree['/repos/acme'] = ['vieja'];
    tree['/repos/acme/vieja/ronin-worktrees'] = [];

    const withoutDir = await pruneOrphanWorktrees([], undefined);
    process.env.WORKTREE_BASE_PATH = '/wt';
    const elsewhere = await pruneOrphanWorktrees([], '/repos');

    expect(withoutDir).toEqual([]);
    expect(elsewhere).toEqual([]);
    expect(rm).not.toHaveBeenCalled();
  });
});
