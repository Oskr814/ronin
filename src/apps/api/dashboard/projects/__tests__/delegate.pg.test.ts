import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';
import type { Access } from '@domains/access/types.js';

const REPO = 'northwind/shoppingcart';
const API = 'northwind/api';
const linear = vi.hoisted(() => ({ issues: null as IssuesIntegration | null, down: false }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({
    resolve: async () => {
      if (linear.down) throw new Error('Linear no responde');
      return linear.issues;
    },
    forget: () => {},
  }),
}));
const repos = vi.hoisted(() => ({ list: [] as RepoEntry[] }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => repos.list,
}));
const launched = vi.hoisted(() => [] as number[]);
vi.mock('@domains/ordering/launch.js', () => ({ launchOrderWorker: async (n: number) => void launched.push(n) }));
// Each one is delegated as from its own page (items/__tests__): here, the
// part of it that makes the work.
const acts = vi.hoisted(() => ({ refuse: '', asked: [] as Array<Record<string, unknown>> }));
vi.mock('@apps/api/dashboard/items/service/acts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@apps/api/dashboard/items/service/acts.js')>()),
  itemActionFor: async (person: { session: { login: string } }, item: string, asked: Record<string, string>) => {
    if (item === acts.refuse) throw new ActionError('Está cerrado en su tracker.');
    acts.asked.push({ item, ...asked });
    const { ref } = (await linear.issues!.search(item.split('/')[1]!))[0]!;
    return delegateTrackerIssue(
      repos.list.find((r) => r.productRepo === asked.repo)!,
      'tienda',
      ref.id,
      person.session.login,
    );
  },
}));

const { ActionError } = await import('@apps/api/dashboard/items/actions.js');
const { delegateTrackerIssue } = await import('@apps/api/dashboard/items/tracker.js');
const { delegatedIssues } = await import('@domains/model/ingest.js');
const { saveOrder } = await import('@domains/model/groups/store.js');
const { saveProject } = await import('@domains/model/projects/store.js');
const { projectsRoutes } = await import('../routes.js');

const CAN: Access = { admin: false, repos: [REPO, API].map((repo) => ({ repo, role: 'todo' })) };
const wake = vi.fn(async () => {});

// Several issues of a project delegated at once (#1146), against a real
// Postgres and a simulated Linear.
describe.skipIf(!TEST_DATABASE_URL)('delegating several issues of a project', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let sim: LinearSimulator;
  let team: string;
  let n: string;
  let ids: string[];

  const send = async (path: string, json: unknown, access = CAN) => {
    const res = await projectsRoutes({ wake }).request(
      `/${n}/${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) },
      { session: { login: 'ana', token: 't' }, access } as never,
    );

    return { status: res.status, body: await res.json() };
  };
  const get = async (path = '') =>
    (await projectsRoutes().request(`/${n}${path}`, undefined, { session: { login: 'ana', token: 't' }, access: CAN } as never)).json();
  const seen = (...keys: number[]) => keys.map((k) => ({ item: `tienda/ENG-${k}`, state: 'Todo', assignee: null as string | null }));
  const taken = async () => (await delegatedIssues(db, REPO)).map((w) => w.key).sort();

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    for (const table of [
      'work_groups',
      'follows',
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
    Object.assign(linear, { down: false });
    Object.assign(acts, { refuse: '', asked: [] });
    launched.length = 0;
    wake.mockClear();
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
    const project = { id: randomUUID(), teamId: team, name: 'Pagos en línea', description: '', content: '', statusId: null, leadId: null };
    sim.projects.set(project.id, project);
    ids = ['Guardar los pagos', 'Listar los pagos', 'Exportar los pagos'].map((title) => {
      const made = sim.createIssue(team, { title });
      sim.editIssue(made.id, { projectId: project.id });
      return made.id;
    });
    const read = await linear.issues!.projects!.get({ connectionId: conn, kind: 'project', id: project.id });
    n = (await saveProject(db, { workspaceId: workspace, repo: REPO }, read)).id;
  });

  const stateOf = (type: string) => sim.teams.get(team)!.states.find((s) => s.type === type)!.id;

  it('says what changed in the tracker since the person saw it, reading it now', async () => {
    // Arrange
    const beto = sim.addUser('beto');
    sim.editIssue(ids[0]!, { stateId: stateOf('completed') });
    sim.editIssue(ids[1]!, { assigneeId: beto.id });

    // Act
    const { body } = await send('check', { items: [...seen(1, 2, 3), { item: 'tienda/ENG-9', state: 'Todo', assignee: null }] });

    // Assert
    expect(body).toEqual({
      changed: [
        { item: 'tienda/ENG-1', key: 'ENG-1', why: 'Se completó' },
        { item: 'tienda/ENG-2', key: 'ENG-2', why: 'Ahora está a nombre de beto' },
        { item: 'tienda/ENG-9', key: 'ENG-9', why: 'Ya no está aquí' },
      ],
      repos: [REPO],
      repo: REPO,
    });
  });

  it('delegates them in a group none of which starts until its order is known, and then in that order', async () => {
    // Act
    const { body } = await send('delegate', { items: seen(1, 2, 3), said: 'ENG-1 va antes', text: 'Usen el proveedor actual' });
    const before = [await taken(), (await get()).project];
    const [, listing, exporting] = ids as [string, string, string];
    await saveOrder(db, launched[0]!, [
      { issue: listing, needs: ids[0]!, needsKey: 'ENG-1', why: 'Usa la tabla que crea', source: 'person', against: 'La tabla ya existe' },
      { issue: exporting, needs: listing, needsKey: 'ENG-2', why: 'Exporta su lista', source: 'read' },
    ]);
    const { project } = await get();

    // Assert
    expect(body).toEqual({ done: 3, failed: [] });
    expect(acts.asked[0]).toMatchObject({ item: 'tienda/ENG-1', action: 'assign', repo: REPO, text: 'Usen el proveedor actual' });
    expect(launched).toHaveLength(1);
    expect(wake).not.toHaveBeenCalled();
    expect(before[0]).toEqual([]);
    expect(before[1].order).toEqual({ state: 'ordering', items: ['tienda/ENG-1', 'tienda/ENG-2', 'tienda/ENG-3'] });
    expect(before[1].issues[0]).toMatchObject({ now: 'ordering', delegated: true });
    expect(await taken()).toEqual(['ENG-1']);
    expect(project.order).toMatchObject({ state: 'ready' });
    expect(project.issues.map((i: { now: string }) => i.now)).toEqual(['queued', 'waiting', 'waiting']);
    expect(project.issues[1].waits).toEqual([
      { item: 'tienda/ENG-1', key: 'ENG-1', why: 'Usa la tabla que crea', from: 'person', by: 'ana', against: 'La tabla ya existe' },
    ]);
  });

  it('delegates one alone without reading its order: it starts now, unless the tracker says it’s blocked', async () => {
    // Arrange
    sim.issues.get(ids[1]!)!.blockedBy = [ids[2]!];

    // Act
    await send('delegate', { items: seen(1) });
    const woken = wake.mock.calls.length;
    await send('delegate', { items: seen(2) });

    // Assert
    expect(launched).toEqual([]);
    expect(woken).toBe(1);
    expect(await taken()).toEqual(['ENG-1']);
    expect((await get()).project.issues[1]).toMatchObject({ now: 'waiting', waits: [{ key: 'ENG-3', from: 'tracker' }] });
  });

  it('leaves out what changed and what couldn’t be, says why, and delegates the rest', async () => {
    // Arrange
    sim.editIssue(ids[0]!, { stateId: stateOf('started') });
    acts.refuse = 'tienda/ENG-2';

    // Act
    const { body } = await send('delegate', { items: seen(1, 2, 3) });

    // Assert
    expect(body).toEqual({
      done: 1,
      failed: [
        { item: 'tienda/ENG-1', key: 'ENG-1', why: 'Pasó a «In Progress»' },
        { item: 'tienda/ENG-2', key: 'ENG-2', why: 'Está cerrado en su tracker.' },
      ],
    });
    expect((await db.selectFrom('work_group_items').select('key').execute()).map((i) => i.key)).toEqual(['ENG-3']);
  });

  it('delegates nothing without the tracker, without the permission, or without saying which of several repositories', async () => {
    // Arrange
    const reader = { admin: false, repos: [{ repo: REPO, role: 'ver', perms: { acciones: false } }] } as unknown as Access;

    // Act
    const refused = await send('delegate', { items: seen(1, 2) }, reader);
    repos.list.push({ productRepo: API, productRepoPath: '/repos/api' });
    const { id } = await db.selectFrom('workspaces').select('id').executeTakeFirstOrThrow();
    await db.insertInto('projects').values({ workspace_id: id, repo: API, config: '{}' }).execute();
    const which = await send('delegate', { items: seen(1, 2) });
    const chosen = await send('check', { items: seen(1, 2) });
    linear.down = true;
    const down = await send('delegate', { items: seen(1, 2), repo: REPO });

    // Assert
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(acts.asked).toEqual([]);
    expect(which).toMatchObject({ status: 400, body: { error: `Falta en qué repositorio se trabajan. Puede ser ${API}, ${REPO}.` } });
    expect(chosen.body).toEqual({ changed: [], repos: [API, REPO] });
    expect(down.status).toBeGreaterThanOrEqual(500);
    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
    expect(await db.selectFrom('work_groups').select('id').execute()).toEqual([]);
  });

  it('shows an order before delegating, and uses it for the same ones without reading it again', async () => {
    // Act
    const { body } = await send('orders', { items: seen(1, 2), said: 'ENG-1 va antes' });
    const reading = await get(`/orders/${body.number}`);
    await saveOrder(db, body.number, [{ issue: ids[1]!, needs: ids[0]!, needsKey: 'ENG-1', why: 'Usa su tabla', source: 'read' }]);
    const ready = await get(`/orders/${body.number}`);
    await send('delegate', { items: seen(1, 2), said: 'ENG-1 va antes' });

    // Assert
    expect(reading).toEqual({ state: 'reading', error: null, waits: [] });
    expect(ready.waits).toEqual([{ item: 'tienda/ENG-2', waits: [{ item: 'tienda/ENG-1', key: 'ENG-1', why: 'Usa su tabla', from: 'read' }] }]);
    expect(launched).toEqual([body.number]);
    expect(wake).toHaveBeenCalledOnce();
    expect(await taken()).toEqual(['ENG-1']);
  });

  it('reads again an order that failed, or starts them without it', async () => {
    // Arrange
    await send('delegate', { items: seen(1, 2) });
    const fail = () => db.updateTable('work_groups').set({ state: 'failed' }).execute();
    await fail();

    // Act
    const failed = (await get()).project.order;
    await send('retry', {});
    const again = (await get()).project.order;
    await fail();
    await send('start', { items: failed.items });

    // Assert
    expect(failed).toEqual({ state: 'failed', items: ['tienda/ENG-1', 'tienda/ENG-2'] });
    expect(again.state).toBe('ordering');
    expect(launched).toHaveLength(2);
    expect(wake).toHaveBeenCalledOnce();
    expect(await taken()).toEqual(['ENG-1', 'ENG-2']);
  });
});
