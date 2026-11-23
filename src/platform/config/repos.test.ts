import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let reposConfigPath = '';
vi.mock('./config.js', () => ({
  config: new Proxy({}, { get: (_t, prop) => (prop === 'reposConfigPath' ? reposConfigPath : undefined) }),
}));

const { loadRepos } = await import('./repos.js');

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-repos-test-'));
  reposConfigPath = join(dir, 'repos.json');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadRepos', () => {
  it('loads and validates a well-formed repos.json', async () => {
    await writeFile(
      reposConfigPath,
      JSON.stringify([
        { productRepo: 'a/b', productRepoPath: '/tmp/a' },
        { productRepo: 'c/d', productRepoPath: '/tmp/c', claudeConfigDir: '/home/x/.claude-c' },
      ]),
    );

    const repos = await loadRepos();
    expect(repos).toEqual([
      { productRepo: 'a/b', productRepoPath: '/tmp/a', claudeConfigDir: undefined, worktreeBaseRef: undefined },
      { productRepo: 'c/d', productRepoPath: '/tmp/c', claudeConfigDir: '/home/x/.claude-c', worktreeBaseRef: undefined },
    ]);
  });

  it('loads worktreeBaseRef when an entry has one, e.g. a repo whose default branch is not main', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', worktreeBaseRef: 'origin/develop' }]));

    const repos = await loadRepos();
    expect(repos[0].worktreeBaseRef).toBe('origin/develop');
  });

  it('loads the apps to explore every night, and rejects anything but a list of names', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', explore: ['backoffice'] }]));
    expect((await loadRepos())[0].explore).toEqual(['backoffice']);

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', explore: 'backoffice' }]));
    await expect(loadRepos()).rejects.toThrow('explore');
  });

  it('loads the bitácora’s switches, and rejects anything but lists of app names (#437)', async () => {
    await writeFile(
      reposConfigPath,
      JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', knowledge: { portalOff: ['tienda'], previews: ['backoffice'] } }]),
    );
    expect((await loadRepos())[0].knowledge).toEqual({ portalOff: ['tienda'], previews: ['backoffice'] });
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', knowledge: { previews: ['backoffice'], code: true } }]));
    expect((await loadRepos())[0].knowledge).toEqual({ previews: ['backoffice'], code: true });
    for (const bad of [['backoffice'], { previews: 'backoffice' }, { otra: ['backoffice'] }, { code: 'sí' }]) {
      await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', knowledge: bad }]));
      await expect(loadRepos()).rejects.toThrow('knowledge');
    }
  });

  it("loads the repo's own concurrency, and rejects anything but a whole number from 1 to 10", async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', concurrency: 2 }]));
    expect((await loadRepos())[0].concurrency).toBe(2);
    for (const bad of [0, 11, 1.5, '2']) {
      await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', concurrency: bad }]));
      await expect(loadRepos()).rejects.toThrow('concurrency');
    }
  });

  it("keeps the model's flags (#501), old ones too (B2a), and rejects anything but { import, write, reflect, commentOrders: boolean, decide: boolean | 'shadow' }", async () => {
    await writeFile(
      reposConfigPath,
      JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', model: { import: true, write: true, decide: 'shadow' } }]),
    );

    const [entry] = await loadRepos();

    expect(entry.model).toEqual({ import: true, write: true, decide: 'shadow' });
    const bads = [
      true,
      { import: 'si' },
      { write: 1 },
      { importar: true },
      [],
      { write: true, decide: 'yes' },
      { write: true, decide: true, reflect: 'si' },
      { commentOrders: 'no' },
    ];
    for (const bad of bads) {
      await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', model: bad }]));

      const loaded = await loadRepos().then(
        () => null,
        (error: Error) => error.message,
      );

      expect(loaded).toContain('model');
    }
  });

  it('keeps reflect with the planner deciding', async () => {
    await writeFile(
      reposConfigPath,
      JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', model: { import: true, write: true, decide: true, reflect: true } }]),
    );

    const [entry] = await loadRepos();

    expect(entry.model).toEqual({ import: true, write: true, decide: true, reflect: true });
  });

  it('keeps commentOrders on its own, without the other steps (§8 step 4)', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', model: { commentOrders: false } }]));

    const [entry] = await loadRepos();

    expect(entry.model).toEqual({ commentOrders: false });
  });

  it('throws when worktreeBaseRef is present but not a string', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', worktreeBaseRef: 42 }]));
    await expect(loadRepos()).rejects.toThrow('worktreeBaseRef');
  });

  it('throws when the file does not exist', async () => {
    await expect(loadRepos()).rejects.toThrow(`No se pudo leer ${reposConfigPath}`);
  });

  it('throws when the file is not valid JSON', async () => {
    await writeFile(reposConfigPath, '{not json');
    await expect(loadRepos()).rejects.toThrow('no es JSON válido');
  });

  it('throws when the file is an empty array', async () => {
    await writeFile(reposConfigPath, '[]');
    await expect(loadRepos()).rejects.toThrow('al menos un repo');
  });

  it('throws when an entry is missing productRepo', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepoPath: '/tmp/a' }]));
    await expect(loadRepos()).rejects.toThrow('productRepo');
  });

  it('throws when an entry is missing productRepoPath', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b' }]));
    await expect(loadRepos()).rejects.toThrow('productRepoPath');
  });

  it('throws when claudeConfigDir is present but not a string', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', claudeConfigDir: 42 }]));
    await expect(loadRepos()).rejects.toThrow('claudeConfigDir');
  });

  it('throws when productRepo is duplicated across entries', async () => {
    await writeFile(
      reposConfigPath,
      JSON.stringify([
        { productRepo: 'a/b', productRepoPath: '/tmp/a' },
        { productRepo: 'c/d', productRepoPath: '/tmp/c' },
        { productRepo: 'a/b', productRepoPath: '/tmp/other' },
      ]),
    );

    await expect(loadRepos()).rejects.toThrow('tiene el repositorio "a/b" duplicado');
  });

  it('keeps a valid agent block and rejects a malformed one', async () => {
    const agent = { model: 'sonnet', effort: '', models: { 'external-review': 'opus' } };
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', agent }]));
    expect((await loadRepos())[0].agent).toEqual(agent);

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', agent: { modle: 'sonnet' } }]));
    await expect(loadRepos()).rejects.toThrow(/campos desconocidos: modle/);

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', agent: { models: { 'fix-review': 3 } } }]));
    await expect(loadRepos()).rejects.toThrow(/agent\.models/);
  });

  // The workspace's levels (#739) reach the entry as agent.tiers: a saved
  // level can't leave every request on a 500.
  it('keeps the fast and normal levels and rejects a malformed one', async () => {
    const agent = { tiers: { fast: { model: 'sonnet' }, normal: { effort: 'high' } } };
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', agent }]));

    const loaded = await loadRepos();

    expect(loaded[0].agent).toEqual(agent);

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', agent: { tiers: { slow: {} } } }]));
    await expect(loadRepos()).rejects.toThrow(/nivel desconocido: slow/);

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', agent: { tiers: { fast: { model: 3 } } } }]));
    await expect(loadRepos()).rejects.toThrow(/agent\.tiers\.fast\.model/);
  });

  // #508: the API fallback is gone. A repos.json that still has it loads
  // as if it didn't, and the log says once to take it out.
  it('ignores an apiFallback left in the file, saying so once', async () => {
    const { log } = await import('../logger.js');
    const info = vi.spyOn(log, 'info').mockImplementation(() => {});
    await writeFile(
      reposConfigPath,
      JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', apiFallback: { apiKeyEnv: 'ANTHROPIC_API_KEY_AB', maxUsd: 30 } }]),
    );

    const [entry] = await loadRepos();
    await loadRepos();

    expect(entry).not.toHaveProperty('apiFallback');
    expect(info.mock.calls.filter(([line]) => String(line).includes('apiFallback'))).toEqual([
      [expect.stringContaining('a/b tiene apiFallback, que ya no existe')],
    ]);
    info.mockRestore();
  });

  it('keeps a valid linear block and rejects a malformed one', async () => {
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', linear: { apiKeyEnv: 'LINEAR_API_KEY_X' } }]));
    expect((await loadRepos())[0].linear).toEqual({ apiKeyEnv: 'LINEAR_API_KEY_X' });

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', linear: { apiKey: 'lin_api_secreto' } }]));
    await expect(loadRepos()).rejects.toThrow(/campos desconocidos: apiKey/);

    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', linear: { apiKeyEnv: 'lin_api_secreto' } }]));
    await expect(loadRepos()).rejects.toThrow(/linear\.apiKeyEnv/);

    const linear = { apiKeyEnv: 'K', explorationProject: { backoffice: 'Mejoras de backoffice' } };
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', linear }]));
    expect((await loadRepos())[0].linear).toEqual(linear);
    await writeFile(
      reposConfigPath,
      JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', linear: { apiKeyEnv: 'K', explorationProject: { backoffice: '' } } }]),
    );
    await expect(loadRepos()).rejects.toThrow(/explorationProject/);
  });

  it('keeps a valid portal block (#114) and rejects a malformed one', async () => {
    const portal = {
      name: 'Northwind',
      apps: { backoffice: { name: 'Backoffice', description: 'Pedidos y clientes' } },
      notifyTo: ['ana@x.com', 'luis@x.com'],
    };
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', portal }]));
    expect((await loadRepos())[0].portal).toEqual(portal);

    for (const [bad, error] of [
      [{ apps: portal.apps }, /portal\.name/],
      [{ name: 'X', apps: {} }, /portal\.apps/],
      [{ name: 'X', apps: { backoffice: 'Backoffice' } }, /portal\.apps\.backoffice/],
      [{ name: 'X', apps: { backoffice: { name: 'B', color: 'red' } } }, /portal\.apps\.backoffice/],
      [{ ...portal, mail: {} }, /campos desconocidos: mail/],
      [{ ...portal, notifyTo: 'ana@x.com' }, /portal\.notifyTo/],
      [{ ...portal, notifyTo: [] }, /portal\.notifyTo/],
      [{ ...portal, notifyTo: ['ana@x.com, luis@x.com'] }, /portal\.notifyTo/],
    ] as const) {
      await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', portal: bad }]));
      await expect(loadRepos()).rejects.toThrow(error);
    }
  });

  it('keeps a valid deploy block (#158) and rejects a malformed one', async () => {
    for (const deploy of [{}, { prerelease: true, selective: false }, { selective: true, auto: { tag: 'v{major}.{minor}.{patch+1}' } }]) {
      await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', deploy }]));
      expect((await loadRepos())[0].deploy).toEqual(deploy);
    }
    await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a' }]));
    expect((await loadRepos())[0].deploy).toBeUndefined();

    for (const [bad, error] of [
      [true, /deploy debe ser un objeto/],
      [{ selective: 'sí' }, /deploy\.selective/],
      [{ prerelease: 1 }, /deploy\.prerelease/],
      [{ workflow: 'deploy.yml' }, /campos desconocidos: workflow/],
      [{ auto: 'v{patch+1}' }, /deploy\.auto debe ser/],
      [{ auto: { tag: 'v1', on: true } }, /deploy\.auto debe ser/],
    ] as const) {
      await writeFile(reposConfigPath, JSON.stringify([{ productRepo: 'a/b', productRepoPath: '/tmp/a', deploy: bad }]));
      await expect(loadRepos()).rejects.toThrow(error);
    }
  });
});
