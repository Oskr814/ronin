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

const { delegateTrackerIssue, exploreTrackerIssue, forgetOpen, pendingTrackerIssue, runPendingAction, specTrackerIssue, trackerQueues } =
  await import('./tracker.js');
const { findWorkExplores } = await import('@domains/commands/spike.js');
const { adoptTrackerWork } = await import('@domains/model/tracker-work.js');
const { findWorkSpecs } = await import('@domains/slices/spec-flow.js');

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

  it("lists the team's open issues the model doesn't have, and delegates one to the chosen repo, ready", async () => {
    const total = sim.createIssue(team, { title: 'El total', description: 'Que sume el IVA' });
    sim.createIssue(team, { title: 'El recibo' });
    const done = sim.createIssue(team, { title: 'El correo' });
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

  // #699: one of them opens its page by its key, and is delegated from there; then it's the model's.
  it('finds an issue the model does not have by its key, and delegates it from its page', async () => {
    const total = sim.createIssue(team, { title: 'El total' });

    const found = await pendingTrackerIssue([entry], 'default', 'ENG-1');
    const elsewhere = await pendingTrackerIssue([entry], 'otro', 'ENG-1');
    const ref = { kind: 'work' as const, id: 'default/ENG-1', key: 'ENG-1', tracker: found!.tracker, pending: { workspace: 'default', repos: found!.repos } };
    const delegated = await runPendingAction(entry, ref, 'ana', { id: 'assign' }, {});
    const after = await pendingTrackerIssue([entry], 'default', 'ENG-1');

    expect(found).toEqual({ tracker: { connectionId: conn, kind: 'work', id: total.id }, key: 'ENG-1', repos: [REPO] });
    expect(elsewhere).toBeNull();
    expect(delegated.key).toBe('ENG-1');
    expect(await db.selectFrom('works').select(['key', 'state']).executeTakeFirstOrThrow()).toEqual({ key: 'ENG-1', state: 'ready' });
    expect(after).toBeNull();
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

  it('refuses a repo of another workspace, and an issue closed in Linear', async () => {
    const done = sim.createIssue(team, { title: 'El correo' });
    sim.editIssue(done.id, { stateId: sim.teams.get(team)!.states.find((s) => s.type === 'canceled')!.id });

    const closed = await delegateTrackerIssue(entry, 'default', done.id, 'ana').catch((error: Error) => error.message);
    const other = await delegateTrackerIssue({ ...entry, productRepo: 'contoso/contoso' }, 'default', done.id, 'ana').catch((error: Error) => error.message);

    expect(closed).toMatch(/ENG-1 está cerrado/);
    expect(other).toMatch(/no es de ese workspace/);
    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
  });

  // #501, B7c: a /spec on one of the team's issues, waiting as a command on its work, which the tick reads.
  it('asks for the spec of an issue: its work, a spec not delegated, and the command the tick takes, once', async () => {
    const total = sim.createIssue(team, { title: 'El total', description: 'Que sume el IVA' });

    const asked = await specTrackerIssue(entry, 'default', total.id, 'ana', { app: 'tienda', text: 'En dos entregas' });
    const again = await specTrackerIssue(entry, 'default', total.id, 'ana', { app: 'tienda' });
    const specs = await findWorkSpecs(REPO);

    expect(asked).toMatchObject({ key: 'ENG-1', existing: false });
    expect(again).toMatchObject({ workId: asked.workId, existing: true });
    expect(again.command.id).toBe(asked.command.id);
    const work = await db.selectFrom('works').select(['origin', 'state']).executeTakeFirstOrThrow();
    expect(work).toEqual({ origin: 'spec', state: 'new' });
    expect(asked.command).toMatchObject({ repo: REPO, number: null, workId: asked.workId, kind: 'spec', status: 'queued' });
    expect(specs).toEqual([
      {
        issue: { number: null, target: { connectionId: conn, kind: 'work', id: total.id }, branch: 'eng-1', key: 'ENG-1', workId: asked.workId },
        url: 'https://linear.app/northwind/issue/ENG-1',
        appName: 'tienda',
        instruction: 'En dos entregas',
        trigger: [expect.objectContaining({ id: Number(asked.command.id), kind: 'command', authorLogin: 'ana' })],
      },
    ]);
    expect(await findWorkSpecs('contoso/contoso')).toEqual([]);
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
