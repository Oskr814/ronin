import { randomUUID } from 'node:crypto';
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

const { searchTrackers } = await import('../search.js');
const { adoptTrackerWork } = await import('@domains/model/tracker-work.js');

// The sidebar's search in a workspace's tracker (#501, step 3), against a
// real Postgres and the simulated Linear.
describe.skipIf(!TEST_DATABASE_URL)("the sidebar's search in the tracker", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let sim: LinearSimulator;
  let team: string;
  const REPO = 'northwind/shoppingcart';
  const entry: RepoEntry = { productRepo: REPO, productRepoPath: '/repos/shoppingcart' };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    for (const table of ['outbox', 'events', 'blocks', 'external_refs', 'tasks', 'works', 'tracker_projects', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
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
        .values({
          slug: 'tienda',
          name: 'Tienda',
          issues_connection_id: conn,
          issues_scope: JSON.stringify({ linear: { connectionId: conn, teamId: team, teamKey: 'ENG', teamName: 'Ingeniería' } }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
  });

  it('finds by its key, open or closed, under the workspace, and tells the ones ronin has', async () => {
    // Arrange
    const luis = sim.addUser('luis');
    const total = sim.createIssue(team, { title: 'El total' });
    sim.editIssue(total.id, { assigneeId: luis.id });
    const done = sim.createIssue(team, { title: 'El correo' });
    sim.editIssue(done.id, { stateId: sim.teams.get(team)!.states.find((s) => s.type === 'completed')!.id });
    await adoptTrackerWork(
      db,
      REPO,
      await linear.issues!.get({ connectionId: (await db.selectFrom('connections').select('id').executeTakeFirstOrThrow()).id, kind: 'work', id: done.id }),
      null,
    );

    // Act
    const [byKey] = await searchTrackers([entry], 'eng-1');
    const [closed] = await searchTrackers([entry], 'ENG-2');

    // Assert
    expect(byKey).toMatchObject({ label: 'Linear · ENG', tracker: 'Linear', repo: REPO, more: false });
    expect(byKey!.hits).toEqual([
      {
        item: 'tienda/ENG-1',
        key: 'ENG-1',
        title: 'El total',
        url: expect.any(String),
        open: true,
        state: expect.any(String),
        assignee: 'luis',
        inRonin: false,
      },
    ]);
    expect(closed!.hits).toMatchObject([{ item: 'tienda/ENG-2', open: false, inRonin: true }]);
  });

  it('finds a project by its name, with how many of its issues are done, and keeps it so its page opens (#954)', async () => {
    // Arrange
    const project = { id: randomUUID(), teamId: team, name: 'Checkout en un paso', description: '', content: '', statusId: null, leadId: null };
    sim.projects.set(project.id, project);
    for (const [title, type] of [
      ['Guardar la dirección', 'completed'],
      ['Validar el stock', 'started'],
    ] as const) {
      const made = sim.createIssue(team, { title });
      sim.editIssue(made.id, { projectId: project.id, stateId: sim.teams.get(team)!.states.find((s) => s.type === type)!.id });
    }

    // Act
    const [found] = await searchTrackers([entry], 'checkout');

    // Assert
    expect(found!.projects).toEqual([
      {
        id: expect.stringMatching(/^project:\d+$/),
        kind: 'project',
        term: expect.objectContaining({ one: 'proyecto' }),
        key: null,
        title: 'Checkout en un paso',
        state: '',
        open: true,
        total: 2,
        done: 1,
        missing: 2,
      },
    ]);
    const kept = await db.selectFrom('tracker_projects').select(['external_id', 'repo']).execute();
    expect(kept).toEqual([{ external_id: project.id, repo: REPO }]);
  });

  it('shows five, says there are more, and asks nothing for one letter', async () => {
    // Arrange
    for (let i = 0; i < 7; i++) sim.createIssue(team, { title: `Caja ${i}` });

    // Act
    const [found] = await searchTrackers([entry], 'Caja');
    const short = await searchTrackers([entry], 'c');

    // Assert
    expect(found!.hits).toHaveLength(5);
    expect(found!.more).toBe(true);
    expect(short).toEqual([]);
  });

  it("says so when the tracker doesn't answer, and finds nothing in a workspace the person doesn't see", async () => {
    // Arrange
    linear.issues = { search: async () => Promise.reject(new Error('sin red')) } as unknown as IssuesIntegration;

    // Act
    const [failed] = await searchTrackers([entry], 'total');
    const unseen = await searchTrackers([{ ...entry, productRepo: 'contoso/contoso' }], 'total');

    // Assert
    expect(failed).toMatchObject({ label: 'Linear · ENG', hits: [], failed: true });
    expect(unseen).toEqual([]);
  });
});
