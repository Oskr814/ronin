import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0022_own_model.ts: what the database itself refuses, so the
// import and the core can't leave the model inconsistent.
describe.skipIf(!TEST_DATABASE_URL)('the own model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace: string;
  let github: string;
  beforeAll(async () => ({ db, drop } = await testDb()));
  beforeEach(async () => {
    for (const table of ['outbox', 'events', 'blocks', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'agent_grants', 'workspace_agents', 'workspace_members', 'workspaces', 'connections', 'identity_accounts', 'users'] as const) {
      await db.deleteFrom(table).execute();
    }
    github = (await db.insertInto('connections').values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    workspace = (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_connection_id: github, code_connection_id: github, issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => drop());

  it('keeps a work with its tasks, its change and its external refs', async () => {
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: 'acme/tienda', config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const work = (await db.insertInto('works').values({ workspace_id: workspace, project_id: project, title: 'Arreglar el carrito', origin: 'assigned', state: 'in_progress', options: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const change = (await db.insertInto('changes').values({ project_id: project, work_id: work, branch: 'ronin/12/slice-1', state: 'open' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('tasks').values({ work_id: work, position: 1, title: 'El total', state: 'in_review', change_id: change }).execute();
    await db.insertInto('external_refs').values([
      { entity_type: 'work', entity_id: work, connection_id: github, kind: 'issue', external_id: 'acme/tienda#12' },
      { entity_type: 'change', entity_id: change, connection_id: github, kind: 'pull_request', external_id: 'acme/tienda#12' },
    ]).execute();

    const refs = await db.selectFrom('external_refs').select(['entity_type', 'kind']).where('external_id', '=', 'acme/tienda#12').orderBy('kind').execute();

    expect(refs).toEqual([{ entity_type: 'work', kind: 'issue' }, { entity_type: 'change', kind: 'pull_request' }]);
  });

  it('refuses a state or an origin outside the model', async () => {
    const state = db.insertInto('works').values({ workspace_id: workspace, title: 'x', origin: 'assigned', state: 'cerrado' as never, options: '{}' }).execute();
    const origin = db.insertInto('works').values({ workspace_id: workspace, title: 'x', origin: 'propuesta' as never, state: 'new', options: '{}' }).execute();

    await expect(state).rejects.toThrow(/works_state_check/);
    await expect(origin).rejects.toThrow(/works_origin_check/);
  });

  it('ties a work that came from a request to it, and only that one', async () => {
    await db.deleteFrom('portal_requests').execute();
    await db.insertInto('portal_requests').values({ number: 41, user_id: 'u1', repo: 'acme/tienda', status: 'aprobado', data: '{}', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }).execute();
    const work = { workspace_id: workspace, title: 'x', state: 'new' as const, options: '{}' };

    await db.insertInto('works').values({ ...work, origin: 'request', request_number: 41 }).execute();
    await expect(db.insertInto('works').values({ ...work, origin: 'request' }).execute()).rejects.toThrow(/works_request/);
    await expect(db.insertInto('works').values({ ...work, origin: 'assigned', request_number: 41 }).execute()).rejects.toThrow(/works_request/);
    await expect(db.insertInto('works').values({ ...work, origin: 'request', request_number: 99 }).execute()).rejects.toThrow(/foreign key/);
  });

  it('refuses the same external thing twice through one connection, but not through another', async () => {
    const jira = (await db.insertInto('connections').values({ integration: 'jira', name: 'JIRA · otro sitio', roles: ['issues'], config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const ref = { entity_type: 'work' as const, entity_id: '1', kind: 'issue', external_id: 'APP-482' };
    await db.insertInto('external_refs').values({ ...ref, connection_id: github }).execute();

    const again = db.insertInto('external_refs').values({ ...ref, entity_id: '2', connection_id: github }).execute();
    await expect(again).rejects.toThrow(/external_refs_external/);
    await db.insertInto('external_refs').values({ ...ref, entity_id: '2', connection_id: jira }).execute();
  });

  it('refuses a connection without roles, or with one that is not a role', async () => {
    const none = db.insertInto('connections').values({ integration: 'x', name: 'x', roles: [], config: '{}' }).execute();
    const unknown = db.insertInto('connections').values({ integration: 'x', name: 'x', roles: ['issues', 'merge'] as never, config: '{}' }).execute();

    await expect(none).rejects.toThrow(/connections_roles/);
    await expect(unknown).rejects.toThrow(/connections_roles/);
  });

  it('keeps one open block per thing and reason, and opens it again once resolved', async () => {
    const block = { entity_type: 'work' as const, entity_id: '7', reason: 'quota' };
    const first = (await db.insertInto('blocks').values({ ...block, unblock: '{}' }).returning('id').executeTakeFirstOrThrow()).id;

    await expect(db.insertInto('blocks').values({ ...block, unblock: '{}' }).execute()).rejects.toThrow(/blocks_open/);
    await db.updateTable('blocks').set({ resolved_at: new Date() }).where('id', '=', first).execute();
    await db.insertInto('blocks').values({ ...block, unblock: '{}' }).execute();
  });

  it('applies an incoming event once, and sends an outgoing write once, by their keys', async () => {
    await db.insertInto('events').values({ source: 'github', kind: 'pull_request.merged', payload: '{}', dedupe_key: 'delivery-1' }).execute();
    await db.insertInto('outbox').values({ connection_id: github, operation: 'comment', payload: '{}', idempotency_key: 'work-1:plan', acting_as: 'service_account' }).execute();

    await expect(db.insertInto('events').values({ source: 'github', kind: 'pull_request.merged', payload: '{}', dedupe_key: 'delivery-1' }).execute()).rejects.toThrow(/dedupe_key/);
    await expect(db.insertInto('outbox').values({ connection_id: github, operation: 'comment', payload: '{}', idempotency_key: 'work-1:plan', acting_as: 'service_account' }).execute()).rejects.toThrow(/idempotency_key/);
  });

  it('only grants an agent the workspace has', async () => {
    const claude = (await db.insertInto('connections').values({ integration: 'claude', name: 'Claude · equipo', roles: ['agent'], config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;

    const orphan = db.insertInto('agent_grants').values({ workspace_id: workspace, connection_id: claude, subject_type: 'all' }).execute();
    await expect(orphan).rejects.toThrow(/agent_grants_agent/);
    await db.insertInto('workspace_agents').values({ workspace_id: workspace, connection_id: claude }).execute();
    await db.insertInto('agent_grants').values({ workspace_id: workspace, connection_id: claude, subject_type: 'all' }).execute();
  });

  it('migrates down and up again', async () => {
    const migration = await import('./migrations/0022_own_model.js');

    await migration.down(db as never);
    await migration.up(db as never);

    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
  });
});
