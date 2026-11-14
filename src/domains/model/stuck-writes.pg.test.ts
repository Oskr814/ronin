import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { dispatchOutbox, type IntegrationRegistry } from '@domains/outbox/outbox.js';
import { reflectWork } from './reflect.js';
import { stuckWritesOf, unblockStuckWrites } from './stuck-writes.js';

// The writes about an issue that didn't go out, as the dashboard shows
// them and a person sends them again or discards them (#501, §7, §8 step 3),
// against a real Postgres: a reflection the fake tracker refuses.
describe.skipIf(!TEST_DATABASE_URL)('the stuck writes of an issue', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let work: string;
  let ana: string;
  let tracker: FakeIssues;
  let registry: IntegrationRegistry;
  const REPO = 'contoso/contoso';

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tasks',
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

    ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: '7', login: 'Ana' }).execute();
    const conn = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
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

    tracker = new FakeIssues({ connectionId: conn });
    const ref = tracker.world.createWork({ title: 'El total' });
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: `${REPO}#12` })
      .execute();
    registry = { resolve: async () => tracker as never };

    // The reflection goes to the fake's own ref of the work, and it refuses it.
    await db.transaction().execute((trx) => reflectWork(trx, { id: work, connectionId: conn, externalId: ref.id }));
    tracker.failures.failNext('reflectState', new IntegrationError('forbidden', 'el token no puede poner labels'));
    await dispatchOutbox(db, { registry });
  });

  const outboxStates = async () => (await db.selectFrom('outbox').select('state').execute()).map((r) => r.state);
  const openBlocks = async () => (await db.selectFrom('blocks').select('reason').where('resolved_at', 'is', null).execute()).map((b) => b.reason);

  it('says which write did not go out and why, for the issue and its PR', async () => {
    const stuck = await stuckWritesOf(db, REPO, [12, 40]);

    expect(stuck).toEqual([
      {
        number: 12,
        expired: false,
        writes: [{ operation: 'issues.reflectState', what: 'el estado del issue (sus labels)', error: 'forbidden: el token no puede poner labels' }],
      },
    ]);
  });

  it('sends it again as the person, now that it can go out', async () => {
    const handled = await unblockStuckWrites(db, REPO, [12], 'retry', 'ana');
    const resolvedBy = (await db.selectFrom('blocks').select('resolved_by_user_id').executeTakeFirstOrThrow()).resolved_by_user_id;
    await dispatchOutbox(db, { registry });

    expect(handled).toBe(1);
    expect(resolvedBy).toBe(ana);
    expect(await outboxStates()).toEqual(['done']);
    expect(await openBlocks()).toEqual([]);
    expect(await stuckWritesOf(db, REPO, [12])).toEqual([]);
  });

  it('discards it: it never goes, and the block resolves', async () => {
    const handled = await unblockStuckWrites(db, REPO, [12], 'discard', 'ana');
    await dispatchOutbox(db, { registry });

    expect(handled).toBe(1);
    expect(await outboxStates()).toEqual(['failed']);
    expect(await openBlocks()).toEqual([]);
  });

  it('has nothing to do on an issue without stuck writes', async () => {
    const handled = await unblockStuckWrites(db, REPO, [99], 'retry', 'ana');

    expect(handled).toBe(0);
    expect(await openBlocks()).toEqual(['write_failed']);
  });
});
