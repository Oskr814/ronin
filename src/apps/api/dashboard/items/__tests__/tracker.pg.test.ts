import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';

// The registry gives the workspace's Linear, on the simulator.
const linear = vi.hoisted(() => ({ issues: null as IssuesIntegration | null }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({ resolve: async () => linear.issues, forget: () => {} }),
}));

const { workContext } = await import('@domains/model/work-context.js');
const { delegateTrackerIssue, exploreTrackerIssue, forgetOpen, pageRepo, pendingRepo, pendingTrackerIssue, runPendingAction, trackerQueues } =
  await import('../tracker.js');
const { findWorkExplores } = await import('@domains/develop/spike.js');
const { adoptTrackerWork } = await import('@domains/model/tracker-work.js');
const { saveProject } = await import('@domains/model/projects/store.js');
const { placeWork } = await import('@domains/model/projects/links.js');

// Delegating an issue of a Linear team from the dashboard (#501, B6d),
// against a real Postgres and the simulated Linear: the team's open issues
// the model doesn't have, and the work made in the chosen repo, ready.
describe.skipIf(!TEST_DATABASE_URL)("a Linear team's issues in the dashboard", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let sim: LinearSimulator;
  let team: string;
  let conn: string;
  const REPO = 'northwind/shoppingcart';
  const entry: RepoEntry = { productRepo: REPO, productRepoPath: '/repos/shoppingcart' };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    forgetOpen();
    for (const table of [
      'commands',
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'works',
      'tracker_projects',
      'projects',
      'workspaces',
      'connections',
    ] as const)
      await db.deleteFrom(table).execute();
    sim = new LinearSimulator();
    team = sim.addTeam('ENG');
    conn = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    linear.issues = new LinearIssues({ connectionId: conn, client: new LinearClient(sim.transport), profile: 'personal', identity: null, teamId: team });
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({
          slug: 'default',
          name: 'Tienda',
          issues_connection_id: conn,
          issues_scope: JSON.stringify({ linear: { connectionId: conn, teamId: team, teamKey: 'ENG', teamName: 'Ingeniería' } }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
  });

  it("lists the team's open issues assigned to the key's owner that the model doesn't have, and delegates one to the chosen repo, ready", async () => {
    const me = sim.addUser('ana');
    const other = sim.addUser('luis');
    sim.viewerId = me.id;
    const total = sim.createIssue(team, { title: 'El total', description: 'Que sume el IVA' });
    const recibo = sim.createIssue(team, { title: 'El recibo' });
    const done = sim.createIssue(team, { title: 'El correo' });
    const notMine = sim.createIssue(team, { title: 'El inventario' });
    for (const issue of [total, recibo, done]) sim.editIssue(issue.id, { assigneeId: me.id });
    sim.editIssue(notMine.id, { assigneeId: other.id });
    sim.editIssue(done.id, { stateId: sim.teams.get(team)!.states.find((s) => s.type === 'completed')!.id });

    const before = await trackerQueues([entry]);
    const delegated = await delegateTrackerIssue(entry, 'default', total.id, 'ana');
    const again = await delegateTrackerIssue(entry, 'default', total.id, 'ana');
    const after = await trackerQueues([entry]);

    expect(before).toEqual([{ workspace: 'default', name: 'Tienda', label: 'Linear · ENG', repos: [REPO], issues: expect.any(Array) }]);
    expect(before[0].issues.map((i) => i.key)).toEqual(['ENG-2', 'ENG-1']);
    expect(again).toEqual(delegated);
    const work = await db.selectFrom('works').select(['id', 'key', 'title', 'body', 'state']).executeTakeFirstOrThrow();
    expect(work).toEqual({ id: delegated.workId, key: 'ENG-1', title: 'El total', body: 'Que sume el IVA', state: 'ready' });
    expect(after[0].issues.map((i) => i.key)).toEqual(['ENG-2']);
  });

  // #699: one opens its page by its key, and is delegated from there; then it's the model's.
  // Not assigned, it isn't in the sidebar: its key is read from Linear.
  it('finds an issue the model does not have by its key, and delegates it from its page', async () => {
    const total = sim.createIssue(team, { title: 'El total' });

    const found = await pendingTrackerIssue([entry], 'default', 'ENG-1');
    const elsewhere = await pendingTrackerIssue([entry], 'otro', 'ENG-1');
    const ref = { kind: 'work' as const, id: 'default/ENG-1', key: 'ENG-1', tracker: found!.tracker, pending: { workspace: 'default', repos: found!.repos } };
    const delegated = await runPendingAction(entry, ref, 'ana', { id: 'assign' }, {});
    const after = await pendingTrackerIssue([entry], 'default', 'ENG-1');

    expect(found).toEqual({ tracker: { connectionId: conn, kind: 'work', id: total.id }, key: 'ENG-1', repos: [REPO], repo: REPO, closed: false });
    expect(elsewhere).toBeNull();
    expect(delegated.key).toBe('ENG-1');
    expect(await db.selectFrom('works').select(['key', 'state']).executeTakeFirstOrThrow()).toEqual({ key: 'ENG-1', state: 'ready' });
    expect(after).toBeNull();
  });

  describe('with several repositories', () => {
    const API = 'northwind/api';
    const entries = [entry, { productRepo: API, productRepoPath: '/repos/api' }];
    const repoOf = async (key: string) => (await pendingTrackerIssue(entries, 'default', key))?.repo;
    let project: string;

    // ENG-1 to ENG-3 are of a project found by the sidebar's search, which
    // keeps it in the workspace's first repo; ENG-4 is of none.
    beforeEach(async () => {
      const { id: workspace } = await db.selectFrom('workspaces').select('id').executeTakeFirstOrThrow();
      await db.insertInto('projects').values({ workspace_id: workspace, repo: API, config: '{}' }).execute();
      const children = ['El total', 'El recibo', 'El correo'].map((title) => {
        const issue = sim.createIssue(team, { title });
        const ref = { connectionId: conn, kind: 'work' as const, id: issue.id, url: '' };

        return { ref, key: issue.identifier, title, url: '', stateName: 'Todo', open: true, done: false, changes: [] };
      });
      sim.createIssue(team, { title: 'El inventario' });
      const saved = await saveProject(
        db,
        { workspaceId: workspace, repo: API },
        {
          ref: { connectionId: conn, kind: 'project', id: 'p1', url: '' },
          kind: 'project',
          key: null,
          title: 'El carrito',
          body: '',
          url: '',
          stateName: 'Started',
          open: true,
          children,
        },
      );
      project = saved.id;
    });

    async function workedIn(repo: string, key: string) {
      const found = await pendingTrackerIssue(entries, 'default', key);
      const ext = await linear.issues!.get(found!.tracker);
      const { id } = await adoptTrackerWork(db, repo, ext, null);
      await placeWork(db, id, project);

      return id;
    }

    it("doesn't take for the project's the repo its search kept it in", async () => {
      const found = await pendingTrackerIssue(entries, 'default', 'ENG-1');

      expect(found).toMatchObject({ repos: [API, REPO] });
      expect(found).not.toHaveProperty('repo');
    });

    it("says the repo where ronin works on others of its project, and none for one that's in none", async () => {
      await workedIn(REPO, 'ENG-2');

      const known = await repoOf('ENG-1');
      const unknown = await repoOf('ENG-4');

      expect(known).toBe(REPO);
      expect(unknown).toBeUndefined();
    });

    it('says none when its project is worked on in several, without counting what was discarded', async () => {
      const wrong = await workedIn(API, 'ENG-2');
      await workedIn(REPO, 'ENG-3');

      const several = await repoOf('ENG-1');
      await db.updateTable('works').set({ state: 'discarded' }).where('id', '=', wrong).execute();
      const one = await repoOf('ENG-1');

      expect(several).toBeUndefined();
      expect(one).toBe(REPO);
    });
  });

  it('has its page in a repo where the person can act, and starts Delegar on its project’s only if they can there', () => {
    const repos = ['northwind/api', 'northwind/backoffice', REPO];
    const only =
      (...of: string[]) =>
      (repo: string) =>
        of.includes(repo);

    const its = pageRepo({ repos, repo: REPO }, only('northwind/api', REPO));
    const another = pageRepo({ repos, repo: REPO }, only('northwind/backoffice'));
    const unknown = pageRepo({ repos }, only('northwind/backoffice', REPO));
    const none = pageRepo({ repos, repo: REPO }, only());

    expect(its).toEqual({ own: REPO, repo: REPO });
    expect(another).toEqual({ own: 'northwind/backoffice' });
    expect(unknown).toEqual({ own: 'northwind/backoffice' });
    expect(none).toEqual({ own: REPO });
  });

  it('refuses to delegate without a repo when there are several and none is known', () => {
    const repos = ['northwind/api', REPO];
    const ref = (repo?: string) => ({ key: 'ENG-1', pending: { workspace: 'default', repos, ...(repo ? { repo } : {}) } });

    const unknown = () => pendingRepo(ref(), { action: 'assign' }, repos[0]);
    const picked = pendingRepo(ref(), { action: 'assign', repo: REPO }, repos[0]);
    const known = pendingRepo(ref(REPO), { action: 'assign' }, REPO);

    expect(unknown).toThrow('Falta en qué repositorio se trabaja ENG-1. Puede ser northwind/api, northwind/shoppingcart.');
    expect([picked, known]).toEqual([REPO, REPO]);
  });

  it("finds by its key a closed issue, which can only be imported (#1292), and none of another team's", async () => {
    // Arrange
    const done = sim.createIssue(team, { title: 'El correo' });
    sim.editIssue(done.id, { stateId: sim.teams.get(team)!.states.find((s) => s.type === 'canceled')!.id });
    const ops = sim.addTeam('OPS');
    sim.createIssue(ops, { title: 'El servidor' });

    // Act
    const closed = await pendingTrackerIssue([entry], 'default', 'ENG-1');
    const elsewhere = await pendingTrackerIssue([entry], 'default', 'OPS-1');

    // Assert
    expect(closed).toMatchObject({ key: 'ENG-1', closed: true });
    expect(elsewhere).toBeNull();
  });

  // One the model has that nobody delegated (a portal request's big one) is delegated from its page the same way.
  it('delegates from its page a work the model has that nobody delegated, keeping its work', async () => {
    const total = sim.createIssue(team, { title: 'El total' });
    const ext = await linear.issues!.get({ connectionId: conn, kind: 'work', id: total.id });
    const { id } = await adoptTrackerWork(db, REPO, ext, null);
    const ref = { kind: 'work' as const, id: 'default/ENG-1', key: 'ENG-1', tracker: ext.ref, pending: { workspace: 'default', repos: [REPO] } };

    const delegated = await runPendingAction(entry, ref, 'ana', { id: 'assign' }, {});

    expect(delegated.workId).toBe(id);
    expect(await db.selectFrom('works').select(['origin', 'state']).executeTakeFirstOrThrow()).toEqual({ origin: 'assigned', state: 'ready' });
  });

  it('keeps with the work what was agreed when delegating it, and comments it on its issue', async () => {
    // Arrange
    const total = sim.createIssue(team, { title: 'El total' });
    const ext = await linear.issues!.get({ connectionId: conn, kind: 'work', id: total.id });
    const ref = { kind: 'work' as const, id: 'default/ENG-1', key: 'ENG-1', tracker: ext.ref, pending: { workspace: 'default', repos: [REPO] } };
    const text = 'Alcance: solo el carrito.\n\n- El IVA va aparte.';

    // Act
    const { workId } = await runPendingAction(entry, ref, 'ana', { id: 'assign' }, { text });

    // Assert
    expect(await workContext(db, workId)).toEqual({ text, by: 'ana' });
    const comments = await db.selectFrom('outbox').select('payload').where('operation', '=', 'issues.comment').execute();
    expect(comments.map((c) => (c.payload as { body: string }).body)).toEqual([`**Contexto con el que se delegó**\n\n${text}\n\n_A pedido de @ana._`]);
  });

  it('refuses a repo of another workspace, and an issue closed in Linear', async () => {
    const done = sim.createIssue(team, { title: 'El correo' });
    sim.editIssue(done.id, { stateId: sim.teams.get(team)!.states.find((s) => s.type === 'canceled')!.id });

    const closed = await delegateTrackerIssue(entry, 'default', done.id, 'ana').catch((error: Error) => error.message);
    const other = await delegateTrackerIssue({ ...entry, productRepo: 'contoso/contoso' }, 'default', done.id, 'ana').catch((error: Error) => error.message);

    expect(closed).toMatch(/ENG-1 está cerrado/);
    expect(other).toMatch(/no es de ese workspace/);
    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
  });

  // #501, B7e: an /explore with one of the team's issues as its focus.
  it('asks to explore an app with an issue as its focus: its work, not delegated, and the candidate the tick launches, once', async () => {
    const total = sim.createIssue(team, { title: 'El total', description: 'Que sume el IVA' });

    const asked = await exploreTrackerIssue(entry, 'default', total.id, 'ana', { app: 'tienda', text: 'Sobre todo en el teléfono' });
    const again = await exploreTrackerIssue(entry, 'default', total.id, 'ana', { app: 'tienda' });
    const explores = await findWorkExplores(REPO);

    expect(asked).toMatchObject({ key: 'ENG-1', existing: false });
    expect(again.command.id).toBe(asked.command.id);
    expect(await db.selectFrom('works').select(['origin', 'state']).executeTakeFirstOrThrow()).toEqual({ origin: 'assigned', state: 'new' });
    expect(asked.command).toMatchObject({ repo: REPO, number: null, workId: asked.workId, kind: 'explore', status: 'queued' });
    expect(explores).toEqual([
      {
        issueNumber: null,
        work: { key: 'ENG-1', ref: { connectionId: conn, kind: 'work', id: total.id }, text: 'Sobre todo en el teléfono' },
        appName: 'tienda',
        trigger: [expect.objectContaining({ id: Number(asked.command.id), kind: 'command', authorLogin: 'ana' })],
      },
    ]);
    expect(await findWorkExplores('contoso/contoso')).toEqual([]);
  });
});
