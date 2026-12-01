import { beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.fn();
const files: Record<string, string> = {};
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
    stopGroup: async () => {},
    fs: {
      exists: async (path: string) => path in files,
      readFile: async (path: string) => {
        if (!(path in files)) throw new Error(`ENOENT ${path}`);
        return files[path];
      },
      rm: async () => {},
    },
  }),
}));
vi.mock('@platform/config/config.js', () => ({ config: { worktreeBaseRef: 'origin/main' } }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBasePath: '/wt' }),
}));

const { appDown } = await import('../runtime.js');

const stateOf = (state: object) => {
  files['/c/.ronin-app/state.json'] = JSON.stringify({ appName: 'web', processes: [], composeFile: '/c/compose.yml', ...state });
  files['/c/compose.yml'] = '';
};

const downArgs = () => exec.mock.calls.find(([file, args]) => file === 'docker' && args.includes('down'))![1];

beforeEach(() => {
  exec.mockReset();
  exec.mockResolvedValue({ stdout: '' });
  for (const key of Object.keys(files)) delete files[key];
});

describe('appDown', () => {
  it("takes an instance's images with it", async () => {
    stateOf({ project: 'ronin-app-northwind-shoppingcart-web-pr-12', instance: 'pr-12' });

    await appDown('/c');

    expect(downArgs().slice(-2)).toEqual(['--rmi', 'local']);
  });

  it("keeps the app's default project's images, for the next run to build from cache", async () => {
    stateOf({ project: 'ronin-app-northwind-shoppingcart-web' });

    await appDown('/c');

    expect(downArgs()).not.toContain('--rmi');
  });
});
