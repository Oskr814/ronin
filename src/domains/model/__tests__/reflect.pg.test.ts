import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { up as reflectOnTracker } from '@platform/db/migrations/0041_reflect_on_tracker.js';
import { applyTracked, issuesConnectionsOf, workingWorks } from '../ingest.js';
import { reflectWork, reflectWorkTasks } from '../reflect.js';

// A work's state goes to its issue on its workspace's tracker (#713): a
// workspace that moved from GitHub Issues to Linear keeps the GitHub issue of
// its works, and a write there only failed and blocked them.
describe.skipIf(!TEST_DATABASE_URL)("a work's reflection, on its workspace's tracker", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let github: string;
  let linear: string;
  let workspace: string;
  let work: string;
  const REPO = 'contoso/contoso';

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const connection = async (integration: 'github' | 'linear', config: Record<string, unknown> = {}) =>
    (
      await db
        .insertInto('connections')
        .values({ integration, name: integration, roles: ['issues'], actor_profile: 'service_account', config: JSON.stringify(config) })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  const ref = (connectionId: string, externalId: string) =>
    db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: connectionId, kind: 'work', external_id: externalId })
      .execute();
  const queued = async () =>
    (await db.selectFrom('outbox').select(['connection_id', 'operation', 'payload', 'state']).orderBy('id').execute()).map((o) => ({
      connection: o.connection_id,
      operation: o.operation,
      id: (o.payload as { ref: { id: string } }).ref.id,
      state: o.state,
    }));

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tracker_items',
      'sync_cursors',
      'works',
      'projects',
      'workspaces',
      'connections',
    ] as const)
      await db.deleteFrom(table).execute();

    github = await connection('github');
    linear = await connection('linear', { org: 'contoso' });
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'contoso', name: 'Contoso', issues_connection_id: linear, code_connection_id: github, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'El total', origin: 'assigned', state: 'in_progress', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await ref(github, `${REPO}#476`);
  });

  it('goes to the Linear issue when it was asked for the GitHub one', async () => {
    await ref(linear, 'DEV-182');

    await db.transaction().execute((trx) => reflectWork(trx, { id: work, connectionId: github, externalId: `${REPO}#476` }));

    expect(await queued()).toEqual([{ connection: linear, operation: 'issues.reflectState', id: 'DEV-182', state: 'pending' }]);
  });

  it("shows a state it's given instead of the work's own, without moving the work (a spec's milestone, #772)", async () => {
    // Arrange
    await ref(linear, 'DEV-182');
    await db.updateTable('works').set({ state: 'new' }).where('id', '=', work).execute();
    const given = { id: work, connectionId: linear, externalId: 'DEV-182' };

    // Act
    await db.transaction().execute((trx) => reflectWork(trx, given, 'in_review'));
    await db.transaction().execute((trx) => reflectWork(trx, given));

    // Assert
    const states = (await db.selectFrom('outbox').select('payload').orderBy('id').execute()).map(
      (o) => (o.payload as { reflection: { state: string } }).reflection.state,
    );
    expect(states).toEqual(['in_review', 'new']);
    expect((await db.selectFrom('works').select('state').where('id', '=', work).executeTakeFirstOrThrow()).state).toBe('new');
  });

  it("queues nothing when the work has no issue on the tracker, nor the GitHub issue's checklist", async () => {
    const given = { id: work, connectionId: github, externalId: `${REPO}#476` };

    const state = await db.transaction().execute((trx) => reflectWork(trx, given));
    const tasks = await db.transaction().execute((trx) => reflectWorkTasks(trx, given));

    expect([state, tasks]).toEqual([false, false]);
    expect(await queued()).toEqual([]);
  });

  it('keeps the issue it was given in a workspace that chose no tracker yet', async () => {
    await db.updateTable('workspaces').set({ issues_connection_id: null }).execute();

    await db.transaction().execute((trx) => reflectWork(trx, { id: work, connectionId: github, externalId: `${REPO}#476` }));

    expect(await queued()).toEqual([{ connection: github, operation: 'issues.reflectState', id: `${REPO}#476`, state: 'pending' }]);
  });

  it("takes a work in progress once, by its tracker's issue, and one with no issue there by the one it has", async () => {
    const before = (await workingWorks(db, REPO)).map((w) => w.ref.id);
    await ref(linear, 'DEV-182');

    const after = (await workingWorks(db, REPO)).map((w) => w.ref.id);

    expect(before).toEqual([`${REPO}#476`]);
    expect(after).toEqual(['DEV-182']);
  });

  it('notes a Linear issue closed outside by its key, as the import kept it, though Linear answers with its own id', async () => {
    await ref(linear, 'DEV-229');
    const closed = {
      ref: { connectionId: linear, kind: 'work' as const, id: '5f0c-linear-uuid', url: 'https://linear.app/x/issue/DEV-229' },
      key: 'DEV-229',
      title: 'El total',
      body: '',
      status: 'closed' as const,
      stateName: 'Done',
      closedReason: 'completed' as const,
      assignee: null,
      author: null,
      createdAt: new Date(),
      blocked: false,
      url: 'https://linear.app/x/issue/DEV-229',
      updatedAt: new Date(),
    };

    const noted = await applyTracked(db, REPO, closed);

    const open = await db.selectFrom('blocks').select('reason').where('resolved_at', 'is', null).execute();
    expect(noted).toBe(true);
    expect(open.map((b) => b.reason)).toEqual(['closed_outside']);
  });

  it("reads only the tracker's connection for a work that has its issue there too", async () => {
    const before = await issuesConnectionsOf(db, REPO);
    await ref(linear, 'DEV-182');

    const after = await issuesConnectionsOf(db, REPO);

    expect(before.sort()).toEqual([github, linear].sort());
    expect(after).toEqual([linear]);
  });

  it('cleans what the launch left: the Linear copy made by the import, the writes to GitHub and their blocks', async () => {
    const copy = await connection('linear', { apiKeyEnv: `LINEAR_API_KEY_CONNECTION_${linear}`, importKey: `linear:LINEAR_API_KEY_CONNECTION_${linear}` });
    await ref(copy, 'DEV-182');
    const write = (state: 'pending' | 'failed') => ({
      connection_id: github,
      operation: 'issues.reflectState',
      payload: JSON.stringify({ ref: { connectionId: github, kind: 'work', id: `${REPO}#476` } }),
      idempotency_key: `k-${state}`,
      acting_as: 'service_account' as const,
      state,
      entity_type: 'work' as const,
      entity_id: work,
    });
    await db
      .insertInto('outbox')
      .values([write('failed'), write('pending')])
      .execute();
    await db
      .insertInto('blocks')
      .values({
        entity_type: 'work',
        entity_id: work,
        reason: 'write_failed',
        unblock: '{}',
        detail: `issues.reflectState: GitHub: work ${REPO}#476 no es un issue de la conexión ${github}`,
      })
      .execute();

    await reflectOnTracker(db as never);

    const refs = await db.selectFrom('external_refs').select(['connection_id', 'external_id']).orderBy('external_id').execute();
    const disabled = await db.selectFrom('connections').select('disabled_at').where('id', '=', copy).executeTakeFirstOrThrow();
    const blocks = await db.selectFrom('blocks').select('resolved_at').execute();
    expect(refs).toEqual([
      { connection_id: linear, external_id: 'DEV-182' },
      { connection_id: github, external_id: `${REPO}#476` },
    ]);
    expect(disabled.disabled_at).not.toBeNull();
    expect((await queued()).map((o) => o.state)).toEqual(['failed', 'failed']);
    expect(blocks.every((b) => b.resolved_at !== null)).toBe(true);
  });
});
