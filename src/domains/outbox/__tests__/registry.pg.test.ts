import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { startGithubSimulator, type RunningSimulator } from '@platform/integrations/github/simulator/server.js';
import { createConnectionRegistry, type ConnectionRegistry } from '@platform/integrations/registry/registry.js';
import { dbConnectionStore } from '@platform/integrations/registry/store.js';
import { dispatchOutbox, enqueueWrite, type IntegrationRegistry } from '../outbox.js';

// The outbox with the connection registry and the real GitHub adapters,
// against a real Postgres and the simulated GitHub: a write noted for a
// connection row goes out with that row's credential.

const REPO = 'northwind/shoppingcart';

describe.skipIf(!TEST_DATABASE_URL)('the outbox through the connection registry', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let gh: RunningSimulator;
  let env: Record<string, string | undefined>;
  let registry: ConnectionRegistry;
  let conn: string;
  let work: string;
  let change: string;
  let ana: string;

  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => drop?.());

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'changes',
      'works',
      'projects',
      'workspaces',
      'connections',
      'identity_accounts',
      'users',
    ] as const) {
      await db.deleteFrom(table).execute();
    }

    gh = await startGithubSimulator();
    gh.sim.addRepo(REPO);
    env = { RONIN_GITHUB_TOKEN: gh.sim.addUser('ronin-bot').token };
    gh.sim.addUser('ana');

    conn = (
      await db
        .insertInto('connections')
        .values({
          integration: 'github',
          name: 'GitHub',
          roles: ['issues', 'code'],
          actor_profile: 'service_account',
          credential_kind: 'token',
          config: JSON.stringify({ tokenEnv: 'RONIN_GITHUB_TOKEN', login: 'ronin-bot' }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, code_connection_id: conn, issues_scope: '{}' })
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
    change = (
      await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: 'ronin/7/slice-1', state: 'open' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;

    registry = createConnectionRegistry({
      store: dbConnectionStore(db),
      personTokens: { tokenOf: async () => null },
      env,
      githubUrl: gh.url,
      onRateLimit: () => {},
    });
  });

  afterEach(async () => gh.stop());

  it("the connection registry serves as the dispatcher's registry", () => {
    const asOutbox: IntegrationRegistry = registry;

    expect(asOutbox.resolve).toBeTypeOf('function');
  });

  it("sends an issue comment and a PR status with the row's credential", async () => {
    const issue = gh.sim.createIssue(REPO, { title: 'El total no suma' });
    const issueRef: ExternalRef = { connectionId: conn, kind: 'work', id: `${REPO}#${issue.number}` };
    const sha = gh.sim.push(REPO, 'ronin/7/slice-1');
    const pull = gh.sim.createPull(REPO, gh.sim.user('ronin-bot'), { title: 'El total', head: 'ronin/7/slice-1', base: 'main' });
    const changeRef: ExternalRef = { connectionId: conn, kind: 'change', id: `${REPO}#${pull.number}` };

    await enqueueWrite(db, {
      connectionId: conn,
      operation: 'issues.comment',
      payload: { ref: issueRef, body: 'Listo el plan' },
      key: 'work-1:plan',
      onBehalfOf: ana,
      concerns: { type: 'work', id: work },
    });
    await enqueueWrite(db, {
      connectionId: conn,
      operation: 'code.setStatus',
      payload: { ref: changeRef, status: { name: 'ronin', state: 'success', description: 'Revisado' } },
      key: 'change-1:status',
      onBehalfOf: null,
      concerns: { type: 'change', id: change },
    });
    const summary = await dispatchOutbox(db, { registry });

    expect(summary).toMatchObject({ sent: 2, retried: 0, failed: 0 });
    const comments = gh.sim.item(REPO, issue.number).comments;
    expect(comments.map((c) => [c.user.login, c.body.split('\n')[0]])).toEqual([['ronin-bot', 'Listo el plan']]);
    const statuses = gh.sim.repo(REPO).statuses.get(sha) ?? [];
    expect(statuses.map((s) => [s.creator.login, s.context, s.state])).toEqual([['ronin-bot', 'ronin', 'success']]);
    const refs = await db.selectFrom('external_refs').select(['entity_type', 'kind', 'external_id']).execute();
    expect(refs).toEqual([{ entity_type: 'work', kind: 'comment', external_id: String(comments[0]!.id) }]);
    const events = await db.selectFrom('events').select(['kind', 'acting_as']).orderBy('id').execute();
    expect(events).toEqual([
      { kind: 'write.sent', acting_as: 'service_account' },
      { kind: 'write.sent', acting_as: 'service_account' },
    ]);
  });

  it("without the connection's token, the write becomes a block that says what is missing", async () => {
    delete env.RONIN_GITHUB_TOKEN;
    const issue = gh.sim.createIssue(REPO, { title: 'El total no suma' });

    await enqueueWrite(db, {
      connectionId: conn,
      operation: 'issues.comment',
      payload: { ref: { connectionId: conn, kind: 'work', id: `${REPO}#${issue.number}` }, body: 'Listo el plan' },
      key: 'work-1:plan',
      onBehalfOf: ana,
      concerns: { type: 'work', id: work },
    });
    const summary = await dispatchOutbox(db, { registry });

    expect(summary).toMatchObject({ sent: 0, failed: 1 });
    const blocks = await db.selectFrom('blocks').select(['reason', 'detail']).execute();
    expect(blocks).toEqual([{ reason: 'write_failed', detail: expect.stringContaining('RONIN_GITHUB_TOKEN') }]);
    expect(gh.sim.item(REPO, issue.number).comments).toEqual([]);
  });
});
