import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { FakeClock } from '@platform/integrations/fakes/common.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';
import type { Access } from '@domains/access/types.js';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';

// The workspace's Linear, on the simulator, and its repository's pull requests, on the fake.
const world = vi.hoisted(() => ({ issues: null as IssuesIntegration | null, repo: null as unknown }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({ resolve: async () => world.issues, forget: () => {} }),
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => world.repo }));

const { importsRoutes } = await import('../routes.js');
const { forgetImportReads } = await import('../service.js');
const { importStateOf } = await import('@apps/api/dashboard/items/service/import-state.js');
const { followImported } = await import('@domains/model/imports/follow.js');
const { saveProject } = await import('@domains/model/projects/store.js');
const { adoptTrackerWork } = await import('@domains/model/tracker-work.js');
const { unlinkPr } = await import('@domains/model/linked-changes.js');

const REPO = 'northwind/shoppingcart';
const DAY = 24 * 3_600_000;
const ANA: Access = { admin: false, repos: [{ repo: REPO, role: 'todo' }] };

const env = (access: Access) => ({ session: { login: 'ana', token: 't' }, access }) as never;
const review = (item: string, prs = true, access = ANA) =>
  importsRoutes().request(`/?item=${encodeURIComponent(item)}&prs=${prs ? 1 : 0}`, undefined, env(access));
const post = (path: string, body: unknown, access = ANA) =>
  importsRoutes().request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }, env(access));

// Importing from the tracker (#1292), against a real Postgres: a Linear
// project with its issues, open and closed, and their pull requests.
describe.skipIf(!TEST_DATABASE_URL)('importing from the tracker', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let sim: LinearSimulator;
  let team: string;
  let conn: string;
  let project: string;
  let repo: FakeRepo;
  let ids: Record<string, string>;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    forgetImportReads();
    for (const table of [
      'sync_cursors',
      'outbox',
      'events',
      'external_refs',
      'tasks',
      'changes',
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
    const issues = new LinearIssues({ connectionId: conn, client: new LinearClient(sim.transport), profile: 'personal', identity: null, teamId: team });
    world.issues = issues;
    repo = fakeRepo(REPO);
    world.repo = { ...repo, connectionId: conn };
    (repo.code.clock as FakeClock).advance(-DAY);
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();

    // ENG-1 done, ENG-2 open, ENG-3 canceled.
    const inLinear = { id: randomUUID(), teamId: team, name: 'Pagos', description: '', content: '', statusId: null, leadId: null };
    sim.projects.set(inLinear.id, inLinear);
    ids = {};
    for (const [key, type] of [
      ['ENG-1', 'completed'],
      ['ENG-2', 'unstarted'],
      ['ENG-3', 'canceled'],
    ] as const) {
      const made = sim.createIssue(team, { title: `Paso ${key}` });
      sim.editIssue(made.id, { projectId: inLinear.id, stateId: sim.teams.get(team)!.states.find((s) => s.type === type)!.id });
      ids[key] = made.id;
    }
    const saved = await saveProject(
      db,
      { workspaceId: workspace, repo: REPO },
      await issues.projects.get({ connectionId: conn, kind: 'project', id: inLinear.id }),
    );
    project = `project:${saved.id}`;
  });

  const works = () => db.selectFrom('works').select(['key', 'state', 'tracker_project_id']).orderBy('key').execute();
  const linked = async () =>
    (
      await db
        .selectFrom('changes')
        .innerJoin('works', 'works.id', 'changes.work_id')
        .innerJoin('external_refs as ref', 'ref.entity_id', 'changes.id')
        .select(['works.key', 'ref.external_id', 'changes.state', 'changes.linked_by'])
        .where('ref.entity_type', '=', 'change')
        .orderBy('ref.external_id')
        .execute()
    ).map((r) => [r.key, r.external_id.replace(`${REPO}#`, '#'), r.state, r.linked_by]);
  const confirm = async (body: { prs: boolean; issues: unknown[] }, item = project) => {
    const res = await post('/', { item, ...body });
    return { status: res.status, body: await res.json() };
  };

  it('shows what it would bring, and imports every issue as it stands with its open pull requests, none delegated', async () => {
    // Arrange
    const closed = await repo.open({ branch: 'feature/ENG-1-viejo', number: 10 });
    await repo.code.closeChange(closed, null);
    await repo.open({ branch: 'feature/ENG-1', number: 11 });
    await repo.open({ branch: 'ana/pagos', body: 'Closes ENG-2', number: 12 });
    await repo.open({ branch: 'ana/otro', body: 'Como en ENG-2', number: 13 });

    // Act
    const res = await review(project);
    const shown = await res.json();
    const done = await confirm({ prs: true, issues: [] });

    // Assert
    expect(res.status).toBe(200);
    expect(shown.issues.map((i: { key: string; prs: Array<{ number: number; picked: boolean }> }) => [i.key, i.prs.map((p) => [p.number, p.picked])])).toEqual([
      ['ENG-1', [[11, true]]],
      [
        'ENG-2',
        [
          [13, false],
          [12, true],
        ],
      ],
      ['ENG-3', []],
    ]);
    expect(done.body).toEqual({ issues: 3, prs: 2, failed: [] });
    const id = project.replace('project:', '');
    expect(await works()).toEqual([
      { key: 'ENG-1', state: 'done', tracker_project_id: id },
      { key: 'ENG-2', state: 'new', tracker_project_id: id },
      { key: 'ENG-3', state: 'discarded', tracker_project_id: id },
    ]);
    expect(await linked()).toEqual([
      ['ENG-1', '#11', 'open', 'ana'],
      ['ENG-2', '#12', 'open', 'ana'],
    ]);
    const writes = await db.selectFrom('outbox').select(['operation', 'payload']).execute();
    expect(writes.map((w) => [w.operation, (w.payload as { url: string }).url.replace(/^.*\//, '')]).sort()).toEqual([
      ['issues.linkChange', '11'],
      ['issues.linkChange', '12'],
    ]);
  });

  it('goes with what the person corrects, and refuses a pull request in two issues or one it never found', async () => {
    // Arrange
    await repo.open({ branch: 'feature/ENG-2', number: 12 });
    await repo.open({ branch: 'ana/otro', body: 'Como en ENG-2 y ENG-3', number: 13 });
    await review(project);
    const picks = (two: number[], three: number[]) => ({
      prs: true,
      issues: [
        { id: ids['ENG-2'], repo: REPO, prs: two },
        { id: ids['ENG-3'], repo: REPO, prs: three },
      ],
    });

    // Act
    const twice = await confirm(picks([13], [13]));
    const odd = await confirm(picks([99], []));
    const before = await works();
    const done = await confirm(picks([], [13]));

    // Assert
    expect([twice.status, odd.status]).toEqual([400, 409]);
    expect(before).toEqual([]);
    expect(done.body).toMatchObject({ issues: 3, prs: 1 });
    expect(await linked()).toEqual([['ENG-3', '#13', 'open', 'ana']]);
  });

  it('without looking for pull requests, brings only the issues, and links none that comes later', async () => {
    // Arrange
    await repo.open({ branch: 'feature/ENG-2', number: 12 });

    // Act
    const shown = await (await review(project, false)).json();
    await confirm({ prs: false, issues: [] });
    (repo.code.clock as FakeClock).advance(365 * 2 * DAY);
    await repo.open({ branch: 'feature/ENG-2-b', number: 14 });
    const later = await followImported(db, { repo: REPO, codeConnectionId: conn, read: (since) => repo.code.changeTexts(repo.project, { first: 100, since }) });

    // Assert
    expect(shown.issues.every((i: { prs: unknown[] }) => i.prs.length === 0)).toBe(true);
    expect(later).toBe(0);
    expect(await linked()).toEqual([]);
  });

  it('imports a single issue, closed too, and leaves alone what the model has', async () => {
    // Arrange
    const ext = await world.issues!.get({ connectionId: conn, kind: 'work', id: ids['ENG-2']! });
    await adoptTrackerWork(db, REPO, ext, null);

    // Act
    const one = await confirm({ prs: true, issues: [] }, 'tienda/ENG-1');
    const again = await confirm({ prs: true, issues: [] }, 'tienda/ENG-2');

    // Assert
    expect(one.body).toMatchObject({ issues: 1 });
    expect(again.body).toMatchObject({ issues: 0 });
    expect((await works()).map((w) => [w.key, w.state])).toEqual([
      ['ENG-1', 'done'],
      ['ENG-2', 'new'],
    ]);
  });

  it("marks one of several issues in each until someone says whose it is, on the issue's page", async () => {
    // Arrange
    await repo.open({ branch: 'ana/pagos', body: 'Closes ENG-1, ENG-2', number: 12 });
    await confirm({ prs: true, issues: [] });
    const page = (key: string) => importStateOf(REPO, { kind: 'work', id: `tienda/${key}`, key, tracker: { connectionId: conn, kind: 'work', id: ids[key]! } });

    // Act
    const before = await page('ENG-2');
    const claimed = await post('/claim', { item: 'tienda/ENG-1', repo: REPO, pr: 12 });
    const after = await Promise.all([page('ENG-1'), page('ENG-2')]);
    const again = await post('/claim', { item: 'tienda/ENG-2', repo: REPO, pr: 12 });

    // Assert
    expect(before).toEqual({ unsurePrs: [expect.objectContaining({ repo: REPO, number: 12, issues: ['ENG-2', 'ENG-1'] })] });
    expect(claimed.status).toBe(200);
    expect(after).toEqual([{ ended: { as: 'done' } }, {}]);
    expect(again.status).toBe(409);
    expect(await linked()).toEqual([['ENG-1', '#12', 'open', 'ana']]);
  });

  it('links on its own a new pull request of an imported issue, once, and not one a person took off', async () => {
    // Arrange
    await confirm({ prs: true, issues: [] });
    const follow = () =>
      followImported(db, { repo: REPO, codeConnectionId: conn, read: (since) => repo.code.changeTexts(repo.project, { first: 100, since }) });
    (repo.code.clock as FakeClock).advance(365 * 2 * DAY);
    await repo.open({ branch: 'feature/ENG-2', number: 20 });
    await repo.open({ branch: 'ana/dos', body: 'Closes ENG-2, ENG-1', number: 21 });
    await repo.open({ branch: 'ana/tres', body: 'Como ENG-2', number: 22 });

    // Act
    const first = await follow();
    const second = await follow();
    const before = await linked();
    await unlinkPr(db, REPO, { connectionId: conn, kind: 'work', id: ids['ENG-2']! }, 20, 'ana');
    const third = await follow();

    // Assert
    expect([first, second, third]).toEqual([1, 0, 0]);
    expect(before).toEqual([['ENG-2', '#20', 'open', 'ronin']]);
    expect(await linked()).toEqual([]);
    const state = await importStateOf(REPO, {
      kind: 'work',
      id: 'tienda/ENG-2',
      key: 'ENG-2',
      tracker: { connectionId: conn, kind: 'work', id: ids['ENG-2']! },
    });
    expect(state.unsurePrs?.map((p) => p.number)).toEqual([21]);
  });

  it("refuses someone without permission, and what isn't in the workspace's tracker", async () => {
    // Act
    const stranger = await review(project, true, { admin: false, repos: [] });
    const reader = await review(project, true, {
      admin: false,
      repos: [{ repo: REPO, role: 'lectura', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }],
    } as Access);
    const missing = await review('tienda/ENG-99');

    // Assert
    expect([stranger.status, reader.status, missing.status]).toEqual([404, 403, 404]);
  });
});
