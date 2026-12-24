import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
const REPO = 'northwind/shoppingcart';
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({
    productRepo: REPO,
    productRepoPath: '/repo',
    linear: { explorationProject: { tienda: 'mejoras de la tienda', panel: 'Ya no existe' } },
  }),
}));
const tracker = vi.hoisted(() => ({ issues: null as IssuesIntegration | null }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({ resolve: async () => tracker.issues, forget: () => {} }),
}));

const { closeExplorationIssue, commentOnExplorationIssue, openExplorationIssue } = await import('../tracker.js');
const { forgetIssuesOf } = await import('@platform/integrations/registry/issues-of.js');

// What an exploration opens, closes and writes on (#501, B7e), against a
// real Postgres: a work of the model when the repo's issues are in Linear,
// a GitHub issue otherwise.
describe.skipIf(!TEST_DATABASE_URL)('the issues of an exploration', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let fake: FakeIssues;
  let linear: string;
  let workspace: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'requests',
      'projects',
      'workspaces',
      'connections',
    ] as const)
      await db.deleteFrom(table).execute();
    forgetIssuesOf();
    linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    fake = new FakeIssues({ connectionId: linear });
    tracker.issues = fake;
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'default', name: 'Tienda', issues_connection_id: linear, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
  });

  const issue = { title: 'El total no suma el envío', body: 'Lo encontró la exploración', key: 'ronin-ficha:tienda/F-0003' };

  it("goes to its app's project in the tracker, and without one when the tracker hasn't it", async () => {
    const planning = { projects: [{ id: 'p1', name: 'Mejoras de la tienda', status: 'Backlog', statusType: 'backlog' }], cycles: [], people: [] };
    fake = new FakeIssues({ connectionId: linear, capabilities: { planning: true }, planning });
    tracker.issues = fake;

    const placed = await openExplorationIssue({ ...issue, app: 'tienda' });
    const loose = await openExplorationIssue({ ...issue, key: 'ronin-ficha:panel/F-0001', app: 'panel' });

    const planned = await fake.plannedWorks!([String(placed.id), String(loose.id)]);
    expect(planned.map((w) => [w.id, w.project?.name])).toEqual([
      [placed.id, 'Mejoras de la tienda'],
      [loose.id, undefined],
    ]);
  });

  it("in Linear, it's a work created once per key and handed to ronin, and the finding keeps its key", async () => {
    const opened = await openExplorationIssue({ ...issue, options: { finding: 'tienda/F-0003' } });
    await db.updateTable('works').set({ state: 'in_progress' }).execute();
    const again = await openExplorationIssue(issue);

    expect(opened).toEqual({ id: 'ENG-1', url: expect.any(String) });
    expect(again.id).toBe('ENG-1');
    const works = await db.selectFrom('works').select(['key', 'origin', 'state', 'options']).execute();
    expect(works).toEqual([{ key: 'ENG-1', origin: 'exploration', state: 'in_progress', options: { finding: 'tienda/F-0003' } }]);
  });

  it('has as its responsible who approved it, and nobody when ronin opens it on its own (#1371)', async () => {
    const { id: ana } = await db.insertInto('users').values({ name: 'Ana', login: 'ana-1371' }).returning('id').executeTakeFirstOrThrow();

    await openExplorationIssue({ ...issue, asker: { login: 'ana-1371' } });
    await openExplorationIssue({ ...issue, key: 'ronin-ficha:tienda/F-0004' });

    const works = await db.selectFrom('works').select('responsible_user_id').orderBy('key').execute();
    expect(works.map((w) => w.responsible_user_id)).toEqual([ana, null]);
  });

  it('closes it as discarded, saying why, and comments on it through the model', async () => {
    await openExplorationIssue(issue);
    const { external_id } = await db.selectFrom('external_refs').select('external_id').where('entity_type', '=', 'work').executeTakeFirstOrThrow();
    const ref = { connectionId: linear, kind: 'work', id: external_id };

    await commentOnExplorationIssue('ENG-1', 'Se aprobó el pull request de exploración #7.');
    const closed = await closeExplorationIssue('ENG-1', 'Cierro este issue: la ficha F-0003 se rechazó.');

    expect(closed).toBe(true);
    expect((await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state).toBe('discarded');
    expect(fake.world.comments(ref).map((c) => c.body)).toEqual([
      expect.stringContaining('Se aprobó el pull request de exploración #7.'),
      expect.stringContaining('la ficha F-0003 se rechazó'),
    ]);
    await expect(closeExplorationIssue('ENG-9', 'no')).rejects.toThrow('ENG-9 no está en el modelo');
  });

  // The installation's GitHub connection, as the issues of a repo that isn't in a workspace yet.
  async function githubIssues(): Promise<FakeIssues> {
    await db.deleteFrom('projects').execute();
    const github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['code', 'issues'], actor_profile: 'app', credential_kind: 'token', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    fake = new FakeIssues({ connectionId: github });
    tracker.issues = fake;

    return fake;
  }

  it("with GitHub Issues, it's a GitHub issue ronin opens through that connection, not a work of the model", async () => {
    const github = await githubIssues();

    const opened = await openExplorationIssue(issue);

    const work = await github.get(github.workRef!({ repo: REPO }, opened.id as number));
    expect(opened).toEqual({ id: expect.any(Number), url: work.url });
    expect([work.title, work.body]).toEqual([issue.title, issue.body]);
    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
  });

  it("with GitHub Issues, closes and comments through the installation's GitHub connection", async () => {
    await githubIssues();
    const { ref } = await fake.create({ title: 'F-0003', body: 'la ficha', project: { repo: REPO } }, 'k');
    const number = Number(ref.id);

    await commentOnExplorationIssue(number, 'Aprobado.');
    const closed = await closeExplorationIssue(number, 'Cierro este issue.');
    const again = await closeExplorationIssue(number, 'Cierro este issue.');

    expect([closed, again]).toEqual([true, false]);
    expect((await fake.get(ref)).closedReason).toBe('not_planned');
    expect(fake.world.comments(ref).map((c) => c.body)).toEqual(['Aprobado.', 'Cierro este issue.']);
  });
});
