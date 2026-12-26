import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { BranchFilter, ProjectBranch } from '@platform/integrations/contract/code.js';

// The code integration's branches, and what it was asked.
const code = vi.hoisted(() => ({ asked: [] as unknown[], branches: [] as unknown[] }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({
    project: { repo: 'northwind/shoppingcart' },
    code: {
      listBranches: async (_project: unknown, filter: BranchFilter) => {
        code.asked.push(filter);
        return (code.branches as ProjectBranch[]).filter((b) => b.name.includes(filter.query ?? ''));
      },
    },
  }),
}));

const { repoBranches } = await import('../actions/branches.js');

describe.skipIf(!TEST_DATABASE_URL)('the branches Delegar offers', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace: string;
  let project: string;
  let connection: string;
  const REPO = 'northwind/shoppingcart';
  const entry: RepoEntry = { productRepo: REPO, productRepoPath: '/repos/shoppingcart', worktreeBaseRef: 'origin/develop' };

  const open = (number: number, title: string, headRefName: string, more: object = {}) =>
    db
      .insertInto('repo_changes')
      .values({ repo: REPO, number, position: number, state: 'open', title, shown: JSON.stringify({ number, title, headRefName, ...more }) })
      .execute();
  const ofWork = async (key: string, number: number, title: string, branch: string) => {
    const work = await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: project, key, title, origin: 'assigned', state: 'in_progress', options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const change = await db
      .insertInto('changes')
      .values({ project_id: project, work_id: work.id, branch, title, state: 'open' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'change', entity_id: change.id, connection_id: connection, kind: 'change', external_id: `${REPO}#${number}` })
      .execute();
  };
  const search = async (q: string) => (await repoBranches(entry, q)).branches;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    code.asked = [];
    code.branches = [];
    for (const table of ['repo_changes', 'repo_reads', 'external_refs', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    connection = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'Código', roles: ['code', 'issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('repo_reads').values({ repo: REPO, read_at: new Date().toISOString() }).execute();
    project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
  });

  it('gives only the main one until something is searched, without asking for the branches', async () => {
    const given = await repoBranches(entry);

    expect(given).toEqual({ root: 'develop', branches: [{ name: 'develop', committedAt: null, change: null }] });
    expect(code.asked).toEqual([]);
  });

  it('finds one by its name, in a quick read, with the key of its work', async () => {
    await ofWork('ENG-11', 41, 'Suma el envío', 'feature/envio');
    code.branches = [{ name: 'feature/envio', committedAt: new Date('2026-12-01T00:00:00Z'), change: { number: 41, title: 'Suma el envío' } }];

    const found = await search('envio');

    expect(found).toEqual([{ name: 'feature/envio', committedAt: '2026-12-01T00:00:00.000Z', change: { number: 41, title: 'Suma el envío', key: 'ENG-11' } }]);
    expect(code.asked).toEqual([expect.objectContaining({ query: 'envio', quick: true })]);
  });

  it("finds one by its pull request's title or number, never a fork's", async () => {
    await open(212, 'Aplica el 10% de descuento', 'ana/rebajas');
    await open(213, 'Otro descuento', 'main', { fork: true });

    const names = await Promise.all(['DESCUENTO', '212', '#212', '!21', '10%', '1_%'].map(async (q) => (await search(q)).map((b) => b.name)));

    expect(names).toEqual([['ana/rebajas'], ['ana/rebajas'], ['ana/rebajas'], ['ana/rebajas'], ['ana/rebajas'], []]);
  });

  it("finds one by its work's key, not by the repository's name in it", async () => {
    await ofWork('ENG-11', 41, 'Suma el envío', 'equipo/uno');
    await ofWork(`${REPO}#12`, 42, 'Otro', 'equipo/dos');

    const found = await Promise.all(['eng-11', '#12', 'shoppingcart'].map(search));

    expect(found.map((all) => all.map((b) => [b.name, b.change?.key]))).toEqual([[['equipo/uno', 'ENG-11']], [['equipo/dos', '#12']], []]);
  });
});
