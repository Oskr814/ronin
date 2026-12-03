import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { dispatchOutbox, type IntegrationRegistry } from '@domains/model/outbox/outbox.js';
import { reflectWork } from '../reflect.js';
import { stuckWritesOf, unblockStuckWrites } from '../stuck-writes.js';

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
    const stuck = await stuckWritesOf(db, REPO, { numbers: [12, 40] });

    expect(stuck).toEqual([
      {
        number: 12,
        expired: false,
        writes: [{ operation: 'issues.reflectState', what: 'el estado del issue (sus labels)', error: 'forbidden: el token no puede poner labels' }],
      },
    ]);
  });

  it('sends it again as the person, now that it can go out', async () => {
    const handled = await unblockStuckWrites(db, REPO, { numbers: [12] }, 'retry', 'ana');
    const resolvedBy = (await db.selectFrom('blocks').select('resolved_by_user_id').executeTakeFirstOrThrow()).resolved_by_user_id;
    await dispatchOutbox(db, { registry });

    expect(handled).toBe(1);
    expect(resolvedBy).toBe(ana);
    expect(await outboxStates()).toEqual(['done']);
    expect(await openBlocks()).toEqual([]);
    expect(await stuckWritesOf(db, REPO, { numbers: [12] })).toEqual([]);
  });

  it('discards it: it never goes, and the block resolves', async () => {
    const handled = await unblockStuckWrites(db, REPO, { numbers: [12] }, 'discard', 'ana');
    await dispatchOutbox(db, { registry });

    expect(handled).toBe(1);
    expect(await outboxStates()).toEqual(['failed']);
    expect(await openBlocks()).toEqual([]);
  });

  it('has nothing to do on an issue without stuck writes', async () => {
    const handled = await unblockStuckWrites(db, REPO, { numbers: [99] }, 'retry', 'ana');

    expect(handled).toBe(0);
    expect(await openBlocks()).toEqual(['write_failed']);
  });
});

// A work whose issue is in Linear (#760): its block is found by its ref
// there, and from its PR's page by the change that belongs to it.
describe.skipIf(!TEST_DATABASE_URL)('the stuck writes of a work of another tracker', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let work: string;
  let linear: string;
  const REPO = 'northwind/shoppingcart';
  const LINEAR_ID = '2b156871-linear';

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
    const connection = (integration: string) =>
      db
        .insertInto('connections')
        .values({ integration, name: integration, roles: integration === 'github' ? ['code'] : ['issues'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow();
    const github = (await connection('github')).id;
    linear = (await connection('linear')).id;
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    work = (
      await db
        .insertInto('works')
        .values({
          workspace_id: workspace,
          project_id: project,
          title: 'Los catálogos globales',
          origin: 'assigned',
          state: 'in_review',
          options: '{}',
          key: 'ENG-575',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: linear, kind: 'work', external_id: LINEAR_ID })
      .execute();
    const change = (
      await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: 'ronin/eng-575/slice-1', state: 'open' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'change', entity_id: change, connection_id: github, kind: 'change', external_id: `${REPO}#1324` })
      .execute();
    const row = (
      await db
        .insertInto('outbox')
        .values({
          connection_id: linear,
          operation: 'issues.linkChange',
          payload: JSON.stringify({
            ref: { connectionId: linear, kind: 'work', id: LINEAR_ID },
            url: `https://github.com/${REPO}/pull/1324`,
            title: 'Los catálogos',
          }),
          idempotency_key: 'link-1324',
          acting_as: 'service_account',
          state: 'failed',
          last_error: 'invalid: Linear: Unable to create issue attachment',
          entity_type: 'work',
          entity_id: work,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('blocks')
      .values({ entity_type: 'work', entity_id: work, reason: 'write_failed', unblock: JSON.stringify({ outbox: [{ id: row }] }) })
      .execute();
  });

  const stuck = [
    {
      key: 'ENG-575',
      expired: false,
      writes: [{ operation: 'issues.linkChange', what: 'el enlace del pull request en el issue', error: 'invalid: Linear: Unable to create issue attachment' }],
    },
  ];

  it('finds them by the work’s ref in its tracker', async () => {
    expect(await stuckWritesOf(db, REPO, { numbers: [], works: [{ connectionId: linear, kind: 'work', id: LINEAR_ID }] })).toEqual(stuck);
  });

  it('finds them from its PR, by the work its change belongs to', async () => {
    expect(await stuckWritesOf(db, REPO, { numbers: [1324] })).toEqual(stuck);
  });

  it('discards them, and the work is free again', async () => {
    const handled = await unblockStuckWrites(db, REPO, { numbers: [1324] }, 'discard', 'ana');

    expect(handled).toBe(1);
    expect(await db.selectFrom('blocks').select('resolved_at').where('entity_id', '=', work).executeTakeFirstOrThrow()).toMatchObject({
      resolved_at: expect.any(Date),
    });
    expect(await stuckWritesOf(db, REPO, { numbers: [1324] })).toEqual([]);
  });
});
