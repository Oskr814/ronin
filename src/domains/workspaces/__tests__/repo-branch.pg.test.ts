import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// What GitHub has: each repo's main branch and its others; `down`, it doesn't answer.
const at = vi.hoisted(() => ({
  db: null as unknown,
  down: false,
  connections: [] as string[],
  repos: {} as Record<string, { main: string; branches: string[] }>,
}));
vi.mock('@platform/git/clone.js', () => ({ cloneIfMissing: async () => 'there' }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({ ...(await original<object>()), record: async () => undefined }));
vi.mock('@platform/integrations/registry/registry.js', async (original) => ({
  ...(await original<object>()),
  resolveIntegration: async (connection: string) => {
    at.connections.push(connection);
    const repoOf = (repo: string) => {
      if (at.down || !at.repos[repo]) throw new IntegrationError('not_found', `no hay un repositorio ${repo}`);
      return at.repos[repo];
    };

    return {
      listProjects: async () => {
        if (at.down) throw new IntegrationError('unauthorized', 'GitHub no responde');

        return Object.entries(at.repos).map(([repo, { main }]) => ({ repo, defaultBranch: main }));
      },
      defaultBranch: async ({ repo }: { repo: string }) => repoOf(repo).main,
      listBranches: async ({ repo }: { repo: string }, { query = '' }: { query?: string }) =>
        repoOf(repo)
          .branches.filter((name) => name.includes(query))
          .map((name) => ({ name, committedAt: null, change: null })),
    };
  },
}));

const { addRepoTo, addWorkspace, removeRepoFrom } = await import('../manage.js');
const { reachableRepos, repoBranchesView } = await import('../repo-branch.js');

const REPO = 'northwind/shoppingcart';

describe.skipIf(!TEST_DATABASE_URL)("a repo's branch when it's added (#1437)", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
    at.down = false;
    at.connections = [];
    at.repos = {
      [REPO]: { main: 'develop', branches: ['develop', 'release', 'release-old'] },
      'contoso/contoso': { main: 'main', branches: ['main'] },
    };
    await addWorkspace('ana-dev', { name: 'Northwind', slug: 'northwind' });
  });

  const add = async (body: Record<string, unknown> = {}) =>
    ((await addRepoTo('ana-dev', 'northwind', { repo: REPO, path: '/srv/repos/shoppingcart', ...body })) as { added: object }).added;

  const savedRef = async () => (await db.selectFrom('projects').select('config').where('repo', '=', REPO).executeTakeFirstOrThrow()).config.worktreeBaseRef;

  it("keeps the repository's main branch, read with its workspace's connection", async () => {
    const workspace = await db.selectFrom('workspaces').select('code_connection_id').executeTakeFirstOrThrow();

    const added = await add();

    expect(added).toMatchObject({ back: false, branch: 'develop', main: 'develop' });
    expect(await savedRef()).toBe('origin/develop');
    expect(at.connections).toEqual([workspace.code_connection_id]);
  });

  it.each(['release', 'origin/release'])('keeps the one chosen instead: %s', async (branch) => {
    const added = await add({ branch });

    expect(added).toMatchObject({ branch: 'release', main: 'develop' });
    expect(await savedRef()).toBe('origin/release');
  });

  it.each([
    ['rel', 'No hay ninguna rama rel en northwind/shoppingcart.'],
    ['con espacios', 'es un nombre de rama'],
  ])("doesn't add it with a branch it doesn't have or that isn't one: %s", async (branch, says) => {
    await expect(add({ branch })).rejects.toThrow(says);

    expect(await db.selectFrom('projects').select('id').execute()).toEqual([]);
  });

  it("adds it all the same when GitHub doesn't answer, and says its branch isn't known", async () => {
    at.down = true;

    const added = await add();

    expect(added).toMatchObject({ branch: null, main: null });
    expect(await savedRef()).toBeUndefined();
  });

  it('leaves one that comes back with the branch it had, unless another is chosen', async () => {
    await add({ branch: 'release' });
    await addRepoTo('ana-dev', 'northwind', { repo: 'contoso/contoso', path: '/srv/repos/contoso' });

    await removeRepoFrom('ana-dev', { repo: REPO });
    const same = await add();
    await removeRepoFrom('ana-dev', { repo: REPO });
    const other = await add({ branch: 'develop' });

    expect(same).toMatchObject({ back: true, branch: 'release', main: 'develop' });
    expect(other).toMatchObject({ back: true, branch: 'develop' });
    expect(await savedRef()).toBe('origin/develop');
  });

  it('offers the repositories its credential reaches that are not in ronin, and none when it does not answer (#1438)', async () => {
    await add();

    const offered = await reachableRepos('northwind');
    at.down = true;
    const down = await reachableRepos('northwind');

    expect(offered.repos).toEqual([{ repo: 'contoso/contoso', main: 'main' }]);
    expect(down.repos).toBeNull();
  });

  it("says each repo's branch, and that one's doesn't exist, without changing it", async () => {
    await add();
    const { config } = await db.selectFrom('projects').select('config').where('repo', '=', REPO).executeTakeFirstOrThrow();
    await db
      .updateTable('projects')
      .set({ config: JSON.stringify({ ...config, worktreeBaseRef: 'origin/main' }) })
      .execute();
    await addRepoTo('ana-dev', 'northwind', { repo: 'contoso/contoso', path: '/srv/repos/contoso' });

    const view = await repoBranchesView('northwind');

    expect(view.branches).toEqual({
      [REPO]: { branch: 'main', main: 'develop', found: false },
      'contoso/contoso': { branch: 'main', main: 'main', found: true },
    });
    expect(await savedRef()).toBe('origin/main');
  });
});
