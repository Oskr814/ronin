import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0022_own_model.ts: what the database itself refuses, so the
// import and the core can't leave the model inconsistent.
describe.skipIf(!TEST_DATABASE_URL)('the own model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace: string;
  let github: string;
  beforeAll(async () => ({ db, drop } = await testDb()));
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
      'tracker_items',
      'projects',
      'agent_grants',
      'workspace_agents',
      'workspace_members',
      'workspaces',
      'connections',
      'identity_accounts',
      'users',
    ] as const) {
      await db.deleteFrom(table).execute();
    }
    github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: github, code_connection_id: github, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  });
  afterAll(async () => drop());

  it('keeps a work with its tasks, its change and its external refs', async () => {
    const project = (
      await db.insertInto('projects').values({ workspace_id: workspace, repo: 'acme/tienda', config: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'Arreglar el carrito', origin: 'assigned', state: 'in_progress', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const change = (
      await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: 'ronin/12/slice-1', state: 'open' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('tasks').values({ work_id: work, position: 1, title: 'El total', state: 'in_review', change_id: change }).execute();
    await db
      .insertInto('external_refs')
      .values([
        { entity_type: 'work', entity_id: work, connection_id: github, kind: 'work', external_id: 'acme/tienda#12' },
        { entity_type: 'change', entity_id: change, connection_id: github, kind: 'change', external_id: 'acme/tienda#12' },
      ])
      .execute();

    const refs = await db.selectFrom('external_refs').select(['entity_type', 'kind']).where('external_id', '=', 'acme/tienda#12').orderBy('kind').execute();

    expect(refs).toEqual([
      { entity_type: 'change', kind: 'change' },
      { entity_type: 'work', kind: 'work' },
    ]);
  });

  it('refuses a state or an origin outside the model, blocked included: that is an open block', async () => {
    const insert = (origin: string, state: string) =>
      db
        .insertInto('works')
        .values({ workspace_id: workspace, title: 'x', origin: origin as never, state: state as never, options: '{}' })
        .execute();

    await expect(insert('assigned', 'cerrado')).rejects.toThrow(/works_state_check/);
    await expect(insert('assigned', 'blocked')).rejects.toThrow(/works_state_check/);
    await expect(insert('propuesta', 'new')).rejects.toThrow(/works_origin_check/);
  });

  it('ties a work that came from a request to it, and only that one', async () => {
    const request = (
      await db
        .insertInto('requests')
        .values({ workspace_id: workspace, channel: 'api', requester_id: 'cliente-7', title: 'Exportar a Excel', state: 'approved', data: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const work = { workspace_id: workspace, title: 'x', state: 'new' as const, options: '{}' };

    await db
      .insertInto('works')
      .values({ ...work, origin: 'request', request_id: request })
      .execute();
    await expect(
      db
        .insertInto('works')
        .values({ ...work, origin: 'request' })
        .execute(),
    ).rejects.toThrow(/works_request/);
    await expect(
      db
        .insertInto('works')
        .values({ ...work, origin: 'assigned', request_id: request })
        .execute(),
    ).rejects.toThrow(/works_request/);
    await expect(
      db
        .insertInto('works')
        .values({ ...work, origin: 'request', request_id: '999999' })
        .execute(),
    ).rejects.toThrow(/foreign key/);
  });

  it('refuses the same external thing twice through one connection, but not through another', async () => {
    const jira = (
      await db
        .insertInto('connections')
        .values({ integration: 'jira', name: 'JIRA · otro sitio', roles: ['issues'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const ref = { entity_type: 'work' as const, entity_id: '1', kind: 'work', external_id: 'APP-482' };
    await db
      .insertInto('external_refs')
      .values({ ...ref, connection_id: github })
      .execute();

    const again = db
      .insertInto('external_refs')
      .values({ ...ref, entity_id: '2', connection_id: github })
      .execute();
    await expect(again).rejects.toThrow(/external_refs_external/);
    await db
      .insertInto('external_refs')
      .values({ ...ref, entity_id: '2', connection_id: jira })
      .execute();
  });

  it('keeps a tracker item and the work it was delegated as on the same issue', async () => {
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear · Acme', roles: ['issues'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('tracker_items')
      .values({ workspace_id: workspace, connection_id: linear, external_id: 'issue-uuid-1', key: 'ENG-12', title: 'El total', data: '{}' })
      .execute();
    const work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, title: 'El total', origin: 'assigned', state: 'new', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: linear, kind: 'work', external_id: 'issue-uuid-1' })
      .execute();

    await expect(
      db
        .insertInto('tracker_items')
        .values({ workspace_id: workspace, connection_id: linear, external_id: 'issue-uuid-1', title: 'otra vez', data: '{}' })
        .execute(),
    ).rejects.toThrow(/tracker_items_external/);
  });

  it('refuses a connection without roles, or with one that is not a role', async () => {
    const insert = (roles: string[]) =>
      db
        .insertInto('connections')
        .values({ integration: 'x', name: 'x', roles: roles as never, config: '{}' })
        .execute();

    await expect(insert([])).rejects.toThrow(/connections_roles/);
    await expect(insert(['issues', 'merge'])).rejects.toThrow(/connections_roles/);
  });

  it('keeps one open block per thing and reason, and opens it again once resolved', async () => {
    const block = { entity_type: 'work' as const, entity_id: '7', reason: 'quota' };
    const first = (
      await db
        .insertInto('blocks')
        .values({ ...block, unblock: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    await expect(
      db
        .insertInto('blocks')
        .values({ ...block, unblock: '{}' })
        .execute(),
    ).rejects.toThrow(/blocks_open/);
    await db.updateTable('blocks').set({ resolved_at: new Date() }).where('id', '=', first).execute();
    await db
      .insertInto('blocks')
      .values({ ...block, unblock: '{}' })
      .execute();
  });

  it('applies an incoming event once, and sends an outgoing write once, by their keys', async () => {
    await db.insertInto('events').values({ source: 'github', kind: 'pull_request.merged', payload: '{}', dedupe_key: 'delivery-1' }).execute();
    await db
      .insertInto('outbox')
      .values({ connection_id: github, operation: 'comment', payload: '{}', idempotency_key: 'work-1:plan', acting_as: 'service_account' })
      .execute();

    await expect(
      db.insertInto('events').values({ source: 'github', kind: 'pull_request.merged', payload: '{}', dedupe_key: 'delivery-1' }).execute(),
    ).rejects.toThrow(/dedupe_key/);
    await expect(
      db
        .insertInto('outbox')
        .values({ connection_id: github, operation: 'comment', payload: '{}', idempotency_key: 'work-1:plan', acting_as: 'service_account' })
        .execute(),
    ).rejects.toThrow(/idempotency_key/);
  });

  it('only grants an agent the workspace has', async () => {
    const claude = (
      await db
        .insertInto('connections')
        .values({ integration: 'claude', name: 'Claude · equipo', roles: ['agent'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    const orphan = db.insertInto('agent_grants').values({ workspace_id: workspace, connection_id: claude, subject_type: 'all' }).execute();
    await expect(orphan).rejects.toThrow(/agent_grants_agent/);
    await db.insertInto('workspace_agents').values({ workspace_id: workspace, connection_id: claude }).execute();
    await db.insertInto('agent_grants').values({ workspace_id: workspace, connection_id: claude, subject_type: 'all' }).execute();
  });

  it('migrates down and up again', async () => {
    const migration = await import('./migrations/0022_own_model.js');
    // What came after and points at its tables goes first, and comes back last.
    const accounts = await import('./migrations/0035_person_accounts.js');
    const team = await import('./migrations/0037_team.js');
    const login = await import('./migrations/0038_person_login.js');
    const aliases = await import('./migrations/0049_workspace_slug_aliases.js');
    const metrics = await import('./migrations/0058_metrics_items.js');
    const projects = await import('./migrations/0072_tracker_projects.js');
    const conversations = await import('./migrations/0085_conversations.js');
    const chatActions = await import('./migrations/0086_chat_actions.js');
    const chatOffered = await import('./migrations/0087_chat_offered.js');
    const chatGaps = await import('./migrations/0091_chat_gaps.js');
    const staged = await import('./migrations/0102_staged_changes.js');
    const stagedReview = await import('./migrations/0103_staged_review.js');
    const stagedPresentation = await import('./migrations/0104_staged_presentation.js');
    const modelLevels = await import('./migrations/0106_model_levels.js');
    const modelProjects = await import('./migrations/0112_model_projects.js');
    const runners = await import('./migrations/0119_runners.js');
    const runnerRuns = await import('./migrations/0120_runner_runs.js');
    const runnerCalls = await import('./migrations/0122_runner_run_calls.js');
    const centralRuns = await import('./migrations/0123_central_runs.js');
    const finishedProjects = await import('./migrations/0124_finished_projects.js');
    const taskCovers = await import('./migrations/0125_task_covers.js');
    const runChanges = await import('./migrations/0127_run_changes.js');
    const workGroups = await import('./migrations/0129_work_groups.js');

    await changingSchema(() => workGroups.down(db as never));
    await changingSchema(() => runChanges.down(db as never));
    await changingSchema(() => taskCovers.down(db as never));
    await changingSchema(() => finishedProjects.down(db as never));
    await changingSchema(() => centralRuns.down(db as never));
    await changingSchema(() => runnerCalls.down(db as never));
    await changingSchema(() => runnerRuns.down(db as never));
    await changingSchema(() => runners.down(db as never));
    await changingSchema(() => modelProjects.down(db as never));
    await changingSchema(() => modelLevels.down(db as never));
    await changingSchema(() => stagedPresentation.down(db as never));
    await changingSchema(() => stagedReview.down(db as never));
    await changingSchema(() => staged.down(db as never));
    await changingSchema(() => chatGaps.down(db as never));
    await changingSchema(() => chatOffered.down(db as never));
    await changingSchema(() => chatActions.down(db as never));
    await changingSchema(() => conversations.down(db as never));
    await changingSchema(() => projects.down(db as never));
    await changingSchema(() => metrics.down(db as never));
    await changingSchema(() => aliases.down(db as never));
    await changingSchema(() => login.down(db as never));
    await changingSchema(() => team.down(db as never));
    await changingSchema(() => accounts.down(db as never));
    await changingSchema(() => migration.down(db as never));
    await changingSchema(() => migration.up(db as never));
    await changingSchema(() => accounts.up(db as never));
    await changingSchema(() => team.up(db as never));
    await changingSchema(() => login.up(db as never));
    await changingSchema(() => aliases.up(db as never));
    await changingSchema(() => metrics.up(db as never));
    await changingSchema(() => projects.up(db as never));
    await changingSchema(() => conversations.up(db as never));
    await changingSchema(() => chatActions.up(db as never));
    await changingSchema(() => chatOffered.up(db as never));
    await changingSchema(() => chatGaps.up(db as never));
    await changingSchema(() => staged.up(db as never));
    await changingSchema(() => stagedReview.up(db as never));
    await changingSchema(() => stagedPresentation.up(db as never));
    await changingSchema(() => modelLevels.up(db as never));
    await changingSchema(() => modelProjects.up(db as never));
    await changingSchema(() => runners.up(db as never));
    await changingSchema(() => runnerRuns.up(db as never));
    await changingSchema(() => runnerCalls.up(db as never));
    await changingSchema(() => centralRuns.up(db as never));
    await changingSchema(() => finishedProjects.up(db as never));
    await changingSchema(() => taskCovers.up(db as never));
    await changingSchema(() => runChanges.up(db as never));

    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
    // Twenty-eight schema changes: with the whole suite at once, more than the default 5 s.
  }, 30_000);
});
