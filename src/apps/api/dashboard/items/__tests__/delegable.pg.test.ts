import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalWork, IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';
import type { Access } from '@domains/access/types.js';

const REPO = 'northwind/shoppingcart';
const linear = vi.hoisted(() => ({ issues: null as IssuesIntegration | null }));
vi.mock('@platform/integrations/registry/registry.js', async (importOriginal) => {
  const resolve = async () => linear.issues;
  return {
    ...(await importOriginal<typeof import('@platform/integrations/registry/registry.js')>()),
    connectionRegistry: () => ({ resolve, forget: () => {} }),
    resolveIntegration: resolve,
  };
});
const numbered = vi.hoisted(() => ({ get: async (): Promise<unknown> => null }));
vi.mock('@platform/integrations/registry/numbered-issues.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/numbered-issues.js')>()),
  issueByNumber: async () => ({ ref: (n: number) => n, issues: { get: () => numbered.get() } }),
}));
const repos = vi.hoisted(() => ({ list: [] as RepoEntry[] }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => repos.list,
}));

const { delegateTrackerIssue, forgetOpen } = await import('../tracker.js');
const { actionsRoutes } = await import('../routes/actions.js');
const { checkIssue } = await import('../service/delegable.js');

const CAN: Access = { admin: false, repos: [{ repo: REPO, role: 'todo' }] };

// Delegating one issue from its page (#1146): read again in its tracker,
// against a real Postgres and a simulated Linear.
describe.skipIf(!TEST_DATABASE_URL)('whether an issue is still as its page showed it', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let sim: LinearSimulator;
  let team: string;
  let id: string;
  const wake = vi.fn(async () => {});

  const send = async (path: string, json: unknown, access = CAN) => {
    const res = await actionsRoutes({ wake }).request(
      `/${encodeURIComponent('tienda/ENG-1')}/${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) },
      { session: { login: 'ana', token: 't' }, access } as never,
    );

    return { status: res.status, body: await res.json() };
  };
  const stateOf = (type: string) => sim.teams.get(team)!.states.find((s) => s.type === type)!.id;
  const seen = { state: 'Todo', assignee: null };
  const works = async () => (await db.selectFrom('works').select('state').execute()).map((w) => w.state);

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    forgetOpen();
    wake.mockClear();
    for (const table of ['outbox', 'events', 'blocks', 'external_refs', 'tasks', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    repos.list = [{ productRepo: REPO, productRepoPath: '/repos/shoppingcart' }];
    sim = new LinearSimulator();
    team = sim.addTeam('ENG');
    const conn = (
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
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
    id = sim.createIssue(team, { title: 'El total' }).id;
  });

  it('is, and it’s delegated', async () => {
    // Act
    const { body } = await send('delegate-check', { seen });
    const done = await send('actions', { action: 'assign', seen: body.now });

    // Assert
    expect(body).toEqual({ stop: null, changed: [], now: seen });
    expect(done.status).toBe(200);
    expect(await works()).toEqual(['ready']);
    expect(wake).toHaveBeenCalledOnce();
  });

  it('says who has it now and its state, and refuses it as it was seen until the person confirms it as it is', async () => {
    // Arrange
    sim.editIssue(id, { assigneeId: sim.addUser('beto').id, stateId: stateOf('started') });

    // Act
    const { body } = await send('delegate-check', { seen });
    const refused = await send('actions', { action: 'assign', seen });
    const before = await works();
    const confirmed = await send('actions', { action: 'assign', seen: body.now });

    // Assert
    expect(body).toMatchObject({ stop: null, changed: ['Ahora está a nombre de beto', 'Pasó a «In Progress»'] });
    expect(refused).toEqual({ status: 409, body: { error: 'Cambió en el tracker. Ahora está a nombre de beto. Pasó a «In Progress».' } });
    expect(before).toEqual([]);
    expect(confirmed.status).toBe(200);
  });

  it('can’t be delegated once it’s completed, or someone delegated it', async () => {
    // Arrange
    sim.editIssue(id, { stateId: stateOf('completed') });
    const completed = await send('delegate-check', { seen });
    sim.editIssue(id, { stateId: stateOf('unstarted') });
    await delegateTrackerIssue(repos.list[0]!, 'tienda', id, 'beto');

    // Act
    const ref = { kind: 'work' as const, id: 'tienda/ENG-1', key: 'ENG-1', tracker: { connectionId: 'c', kind: 'work' as const, id } };
    const taken = await checkIssue(REPO, ref, seen);

    // Assert
    expect(completed.body).toMatchObject({ stop: 'Se completó', changed: [] });
    expect(taken.stop).toBe('Alguien ya lo delegó');
  });

  it('is taken up again once it’s open after its work ended', async () => {
    // Arrange
    await delegateTrackerIssue(repos.list[0]!, 'tienda', id, 'beto');
    await db.updateTable('works').set({ state: 'discarded', closed_at: new Date() }).execute();
    forgetOpen();

    // Act
    const { body } = await send('delegate-check', { seen });
    const done = await send('actions', { action: 'assign', seen: body.now });

    // Assert
    expect(body).toEqual({ stop: null, changed: [], now: seen });
    expect(done.status).toBe(200);
    expect(await works()).toEqual(['ready']);
    expect(wake).toHaveBeenCalledOnce();
  });

  it('isn’t known without the tracker, nor said to who can’t act there', async () => {
    // Arrange
    const reader = { admin: false, repos: [{ repo: REPO, role: 'ver', perms: { acciones: false } }] } as unknown as Access;
    const refused = await send('delegate-check', { seen }, reader);
    vi.spyOn(linear.issues!, 'get').mockRejectedValue(new Error('no responde'));

    // Act
    const down = await send('actions', { action: 'assign', seen });

    // Assert
    expect(refused.status).toBe(403);
    expect(down).toEqual({ status: 502, body: { error: 'No se pudo comprobar en el tracker que siga igual. Se puede volver a intentar.' } });
    expect(await works()).toEqual([]);
  });

  it('reads one of GitHub by its number, and doesn’t compare who had it if the page didn’t say', async () => {
    // Arrange
    const work = {
      ref: { connectionId: '1', kind: 'work', id: `${REPO}#7` },
      status: 'open',
      stateName: 'open',
      closedReason: null,
      assignee: { login: 'beto' },
    };
    numbered.get = async () => work as unknown as ExternalWork;
    const ref = { kind: 'issue' as const, number: 7 } as never;

    // Act
    const unsaid = await checkIssue(REPO, ref, { state: 'open' });
    numbered.get = async () => ({ ...work, status: 'closed', stateName: 'closed', closedReason: 'not_planned' });
    const closed = await checkIssue(REPO, ref, { state: 'open' });

    // Assert
    expect(unsaid).toEqual({ stop: null, changed: [], now: { state: 'open', assignee: 'beto' } });
    expect(closed.stop).toBe('Se cerró');
  });
});
