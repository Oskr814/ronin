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
// Nothing of it goes to the repo's GitHub issues.
const github = vi.hoisted(() => ({ createIssue: vi.fn(), commentOnIssue: vi.fn() }));
vi.mock('../issue-writes.js', () => ({ createIssueAs: github.createIssue, commentOnIssueAs: github.commentOnIssue }));

const { createInTracker, creationKey, parseNewIssue } = await import('../new-issue.js');
const { otherTracker } = await import('@domains/model/tracker-work.js');

// The dashboard's «Nuevo issue» in a workspace whose issues are in Linear:
// created there, and a work of the model right away, against a real
// Postgres and the simulated Linear.
describe.skipIf(!TEST_DATABASE_URL)("a new issue in a workspace with Linear's issues", () => {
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
    github.createIssue.mockReset();
    github.commentOnIssue.mockReset();
    for (const table of ['commands', 'outbox', 'events', 'blocks', 'external_refs', 'tasks', 'works', 'projects', 'workspaces', 'connections'] as const)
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

  it('creates it in Linear, a work of the model the dashboard opens by its key, and nothing on GitHub', async () => {
    const tracker = (await otherTracker(REPO))!;
    const issue = parseNewIssue({ title: 'El total', body: 'Que sume el IVA' }, [], { tracker: true });

    const created = await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-1'));
    const again = await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-1'));

    expect(created).toEqual({ id: 'tienda/ENG-1', key: 'ENG-1', url: 'https://linear.app/northwind/issue/ENG-1', workId: expect.any(String) });
    expect(again).toEqual(created);
    expect([...sim.issues.values()].map((i) => i.title)).toEqual(['El total']);
    expect([...sim.issues.values()][0].description).toContain('Lo creó ana desde el tablero de ronin.');
    const work = await db.selectFrom('works').select(['id', 'key', 'title', 'origin', 'state']).executeTakeFirstOrThrow();
    expect(work).toEqual({ id: created.workId, key: 'ENG-1', title: 'El total', origin: 'assigned', state: 'new' });
    expect(github.createIssue).not.toHaveBeenCalled();
    expect(github.commentOnIssue).not.toHaveBeenCalled();
  });

  it('delegates it to ronin when asked, once', async () => {
    const tracker = (await otherTracker(REPO))!;
    const issue = parseNewIssue({ title: 'El total', after: 'assign' }, [], { tracker: true });

    await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-2'));
    await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-2'));

    expect(await db.selectFrom('works').select(['key', 'state']).execute()).toEqual([{ key: 'ENG-1', state: 'ready' }]);
    expect(github.createIssue).not.toHaveBeenCalled();
  });

  // #1137: with the agent and level chosen in Nuevo issue.
  it('delegates it with the agent and level chosen', async () => {
    // Arrange
    const tracker = (await otherTracker(REPO))!;
    const issue = parseNewIssue({ title: 'El total', after: 'assign' }, [], { tracker: true });
    const codex = (
      await db
        .insertInto('connections')
        .values({ integration: 'codex', name: 'Codex', roles: ['agent'], credential_kind: 'subscription', config: JSON.stringify({ account: 'equipo' }) })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    // Act
    await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-run'), { agent: codex, level: 'fast' });

    // Assert
    expect(await db.selectFrom('works').select(['state', 'agent_connection_id', 'options']).execute()).toEqual([
      { state: 'ready', agent_connection_id: codex, options: expect.objectContaining({ run: { level: 'fast' } }) },
    ]);
  });

  it('makes a spec of it a work of origin spec, not delegated, and queues nothing: the dashboard asks for its spec next (#772)', async () => {
    // Arrange
    const tracker = (await otherTracker(REPO))!;
    const issue = parseNewIssue({ title: 'El total', after: 'spec', app: 'tienda', instruction: 'En dos entregas' }, ['tienda'], { tracker: true });

    // Act
    await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-3'));

    // Assert
    expect(await db.selectFrom('works').select(['origin', 'state']).executeTakeFirstOrThrow()).toEqual({ origin: 'spec', state: 'new' });
    expect(await db.selectFrom('commands').select('id').execute()).toEqual([]);
    expect(github.commentOnIssue).not.toHaveBeenCalled();
  });

  it("puts it in the team's cycle chosen, checked against the tracker's planning", async () => {
    const cycle = sim.addCycle(team, { number: 17, startsAt: '2026-11-16T00:00:00Z', endsAt: '2026-11-30T00:00:00Z', current: true });
    const tracker = (await otherTracker(REPO))!;
    const planning = await tracker.issues.planning!();
    const issue = parseNewIssue({ title: 'El total', cycleId: cycle }, [], { planning, tracker: true });

    await createInTracker(entry, tracker, 'ana', issue, creationKey('ana', 'dialogo-4'));

    expect([...sim.issues.values()][0].cycleId).toBe(cycle);
    expect(() => parseNewIssue({ title: 'x', cycleId: 'otro' }, [], { planning, tracker: true })).toThrow('ciclo');
  });

  it('leaves a repo whose workspace has its issues on GitHub as it was', async () => {
    const gh = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.updateTable('workspaces').set({ issues_connection_id: gh }).execute();

    const tracker = await otherTracker(REPO);

    expect(tracker).toBeNull();
  });
});
