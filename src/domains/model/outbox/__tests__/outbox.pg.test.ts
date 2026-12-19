import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { FakeClock } from '@platform/integrations/fakes/common.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import type { Roles, WriteRole } from '../types.js';
import { BACKOFF_BASE_MS, EXPIRE_MS, LEASE_MS, dispatchOutbox, enqueueWrite, hasDueWrites, unblockWrites, type IntegrationRegistry } from '../outbox.js';

// The outbox (#501, §7) against a real Postgres, with the in-memory fakes of
// the integrations and a clock the test moves: no sleeps.
describe.skipIf(!TEST_DATABASE_URL)('the outbox', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let clock: FakeClock;
  let ana: string;
  let beto: string;
  let appConn: string;
  let personalConn: string;
  let work: string;
  let change: string;
  let issues: FakeIssues;
  let personalIssues: FakeIssues;
  let code: FakeCode;
  let calls: string[];
  let registry: IntegrationRegistry;
  let issue: ExternalRef;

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
      'projects',
      'workspaces',
      'connections',
      'identity_accounts',
      'users',
    ] as const) {
      await db.deleteFrom(table).execute();
    }

    clock = new FakeClock('2026-11-02T12:00:00Z');
    ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
    beto = (await db.insertInto('users').values({ name: 'Beto' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: 'ana', login: 'ana' }).execute();
    const connection = (name: string, profile: 'app' | 'personal') =>
      db
        .insertInto('connections')
        .values({ integration: 'github', name, roles: ['issues', 'code'], actor_profile: profile, config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow();
    appConn = (await connection('GitHub · app', 'app')).id;
    personalConn = (await connection('GitHub · token de Ana', 'personal')).id;
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const project = (
      await db.insertInto('projects').values({ workspace_id: workspace, repo: 'contoso/contoso', config: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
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
        .values({ project_id: project, work_id: work, branch: 'ronin/12/slice-1', state: 'open' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    issues = new FakeIssues({ connectionId: appConn, clock });
    personalIssues = new FakeIssues({ connectionId: personalConn, clock, actor: { profile: 'personal', identity: { id: 'ana', login: 'ana' } } });
    code = new FakeCode({ connectionId: personalConn, clock, actor: { profile: 'personal', identity: { id: 'ana', login: 'ana' } } });
    calls = [];
    registry = registryOf({ [appConn]: { issues }, [personalConn]: { issues: personalIssues, code } }, calls);
    issue = issues.world.createWork({ title: 'El total' });
  });

  afterAll(async () => drop());

  const comment = (key: string, body = 'Listo el plan', over: Partial<Parameters<typeof enqueueWrite<'issues.comment'>>[1]> = {}) =>
    enqueueWrite(
      db,
      {
        connectionId: appConn,
        operation: 'issues.comment',
        payload: { ref: issue, body },
        key,
        onBehalfOf: ana,
        concerns: { type: 'work', id: work },
        ...over,
      },
      clock,
    );
  const dispatch = (over: Partial<Parameters<typeof dispatchOutbox>[1]> = {}) => dispatchOutbox(db, { registry, clock, ...over });
  const row = (key: string) => db.selectFrom('outbox').selectAll().where('idempotency_key', '=', key).executeTakeFirstOrThrow();
  const openBlocks = () => db.selectFrom('blocks').select(['entity_type', 'entity_id', 'reason', 'detail']).where('resolved_at', 'is', null).execute();

  it('sends a write once, with its event and its external ref, and enqueuing the same key again is a no-op', async () => {
    const first = await comment('work-1:plan');
    const again = await comment('work-1:plan', 'otro texto');

    const summary = await dispatch();

    expect(first.created).toBe(true);
    expect(again).toEqual({ id: null, created: false });
    expect(summary).toMatchObject({ sent: 1, retried: 0, failed: 0 });
    expect(issues.world.comments(issue).map((c) => c.body)).toEqual(['Listo el plan']);
    expect(await row('work-1:plan')).toMatchObject({ state: 'done', attempts: 1, done_at: clock.now() });
    const events = await db
      .selectFrom('events')
      .select(['kind', 'source', 'on_behalf_of_user_id', 'acting_as', 'entity_type', 'entity_id', 'dedupe_key'])
      .execute();
    expect(events).toEqual([
      {
        kind: 'write.sent',
        source: 'outbox',
        on_behalf_of_user_id: ana,
        acting_as: 'app',
        entity_type: 'work',
        entity_id: work,
        dedupe_key: 'outbox:work-1:plan',
      },
    ]);
    const refs = await db.selectFrom('external_refs').select(['entity_type', 'entity_id', 'kind']).execute();
    expect(refs).toEqual([{ entity_type: 'work', entity_id: work, kind: 'comment' }]);
  });

  it('sends a write again without duplicating it when its first try went out and was not marked done', async () => {
    await comment('work-1:plan');
    await issues.comment(issue, 'Listo el plan', 'work-1:plan');

    await dispatch();

    expect(issues.world.comments(issue)).toHaveLength(1);
    expect(await row('work-1:plan')).toMatchObject({ state: 'done' });
  });

  it("tells the integration it's the write's first try only on its first claim", async () => {
    await comment('work-1:plan');
    const sent = vi.spyOn(issues, 'comment');
    issues.failures.failNext('comment', new IntegrationError('transient', 'un 502'));

    await dispatch();
    clock.advance(BACKOFF_BASE_MS);
    await dispatch();

    expect(sent.mock.calls.map((c) => c[3])).toEqual([{ firstTry: true }, { firstTry: false }]);
    expect(issues.world.comments(issue)).toHaveLength(1);
  });

  it('retries a transient failure with the same key and a growing wait', async () => {
    await comment('work-1:plan');
    issues.failures.failNext('comment', new IntegrationError('transient', 'un 502'));
    issues.failures.failNext('comment', new IntegrationError('transient', 'otro 502'));

    const first = await dispatch();
    const afterFirst = await row('work-1:plan');
    clock.advance(BACKOFF_BASE_MS - 1);
    const tooSoon = await dispatch();
    clock.advance(1);
    await dispatch();
    const afterSecond = await row('work-1:plan');
    clock.advance(2 * BACKOFF_BASE_MS);
    const third = await dispatch();

    expect(first.retried).toBe(1);
    expect(afterFirst).toMatchObject({ state: 'pending', attempts: 1, last_error: 'transient: un 502' });
    expect(afterFirst.next_attempt_at.getTime() - Date.parse('2026-11-02T12:00:00Z')).toBe(BACKOFF_BASE_MS);
    expect(tooSoon).toMatchObject({ sent: 0, retried: 0 });
    expect(afterSecond).toMatchObject({ state: 'pending', attempts: 2, last_error: 'transient: otro 502' });
    expect(afterSecond.next_attempt_at.getTime() - Date.parse('2026-11-02T12:01:00Z')).toBe(2 * BACKOFF_BASE_MS);
    expect(third.sent).toBe(1);
    expect(issues.world.comments(issue)).toHaveLength(1);
  });

  it('waits until the integration says it works again when that is later than its backoff', async () => {
    await comment('work-1:plan');
    const resetAt = new Date(clock.now().getTime() + 30 * 60_000);
    issues.failures.failNext('comment', new IntegrationError('rate_limited', 'límite de la API', { resetAt }));

    await dispatch();
    clock.advance(29 * 60_000);
    const before = await dispatch();
    clock.advance(60_000);
    const after = await dispatch();

    expect((await row('work-1:plan')).attempts).toBe(2);
    expect(before.sent).toBe(0);
    expect(after.sent).toBe(1);
  });

  it('turns a failure that retrying will not fix into a block on its work, with an event of who asked', async () => {
    await comment('work-1:plan');
    issues.failures.failNext('comment', new IntegrationError('unauthorized', 'la credencial venció'));

    const summary = await dispatch();

    expect(summary.failed).toBe(1);
    expect(await row('work-1:plan')).toMatchObject({ state: 'failed', last_error: 'unauthorized: la credencial venció' });
    expect(await openBlocks()).toEqual([{ entity_type: 'work', entity_id: work, reason: 'write_failed', detail: 'issues.comment: la credencial venció' }]);
    const events = await db.selectFrom('events').select(['kind', 'on_behalf_of_user_id', 'acting_as']).orderBy('id').execute();
    expect(events).toEqual([
      { kind: 'write.failed', on_behalf_of_user_id: ana, acting_as: 'app' },
      { kind: 'block.opened', on_behalf_of_user_id: ana, acting_as: 'app' },
    ]);
  });

  it('keeps one open block per work when a second write about it fails, by another connection', async () => {
    const personalIssue = personalIssues.world.createWork({ title: 'El total' });
    await comment('work-1:a');
    await comment('work-1:b', 'Listo el plan', { connectionId: personalConn, payload: { ref: personalIssue, body: 'Listo el plan' } });
    issues.failures.failNext('comment', new IntegrationError('not_found', 'el issue no existe'));
    personalIssues.failures.failNext('comment', new IntegrationError('forbidden', 'sin permiso'));

    await dispatch();

    const blocks = await db.selectFrom('blocks').select(['detail', 'unblock']).execute();
    expect(blocks).toHaveLength(1);
    expect(blocks[0].detail).toBe('issues.comment: sin permiso');
    expect((blocks[0].unblock as { outbox: { code: string }[] }).outbox.map((o) => o.code)).toEqual(['not_found', 'forbidden']);
  });

  it('turns a write that has not gone out in a day into a block, without sending it', async () => {
    await comment('work-1:plan');
    issues.failures.failNext('comment', new IntegrationError('transient', 'un 503'));
    await dispatch();

    clock.advance(EXPIRE_MS);
    const summary = await dispatch();

    expect(summary).toMatchObject({ expired: 1, sent: 0 });
    expect(issues.world.comments(issue)).toHaveLength(0);
    expect(await openBlocks()).toEqual([
      { entity_type: 'work', entity_id: work, reason: 'write_expired', detail: 'issues.comment: no salió en un día; el último error: transient: un 503' },
    ]);
  });

  it('never waits past the day: a reset after it expires the write at the day', async () => {
    await comment('work-1:plan');
    clock.advance(EXPIRE_MS - 60_000);
    issues.failures.failNext('comment', new IntegrationError('rate_limited', 'límite', { resetAt: new Date(clock.now().getTime() + 3 * 60 * 60_000) }));
    await dispatch();

    clock.advance(60_000);
    const summary = await dispatch();

    expect(summary.expired).toBe(1);
  });

  it('reclaims a write left in sending by a dispatcher that died, once its lease ran out', async () => {
    await comment('work-1:plan');
    await db
      .updateTable('outbox')
      .set({ state: 'sending', attempts: 1, next_attempt_at: new Date(clock.now().getTime() + LEASE_MS).toISOString() })
      .execute();

    const during = await dispatch();
    clock.advance(LEASE_MS);
    const after = await dispatch();

    expect(during.sent).toBe(0);
    expect(after.sent).toBe(1);
    expect(await row('work-1:plan')).toMatchObject({ state: 'done', attempts: 2 });
  });

  it('lets a dispatcher whose lease ran out finish nothing that another one took since', async () => {
    await comment('work-1:plan');
    const entered = deferred<void>();
    const release = deferred<void>();
    const slow = registryOf({ [appConn]: { issues: gate(issues, 'comment', entered, release) } }, []);

    const first = dispatchOutbox(db, { registry: slow, clock });
    await entered.promise;
    clock.advance(LEASE_MS);
    const second = await dispatch();
    release.resolve();

    expect(second.sent).toBe(1);
    expect(await first).toMatchObject({ lost: 1, sent: 0 });
    expect(issues.world.comments(issue)).toHaveLength(1);
    expect(await db.selectFrom('events').select('kind').execute()).toEqual([{ kind: 'write.sent' }]);
  });

  it('sends each write once with dispatchers running at the same time', async () => {
    const works = await Promise.all(
      Array.from({ length: 12 }, (_, i) => issues.world.createWork({ title: `Issue ${i}` })).map((ref, i) =>
        enqueueWrite(
          db,
          { connectionId: appConn, operation: 'issues.comment', payload: { ref, body: `Comentario ${i}` }, key: `k-${i}`, onBehalfOf: null, concerns: null },
          clock,
        ),
      ),
    );

    const summaries = await Promise.all([dispatch({ batch: 2 }), dispatch({ batch: 2 }), dispatch({ batch: 3 })]);

    expect(works).toHaveLength(12);
    expect(summaries.reduce((n, s) => n + s.sent, 0)).toBe(12);
    expect(calls.filter((c) => c === 'issues.comment')).toHaveLength(12);
  });

  it("sends only the writes about one thing when asked for it, and leaves the others' to the next pass", async () => {
    await comment('work-1:plan');
    await comment('change-1:note', 'Sobre el cambio', { concerns: { type: 'change', id: change } });

    const summary = await dispatch({ concerns: { type: 'work', id: work } });

    expect(summary.sent).toBe(1);
    expect(await row('work-1:plan')).toMatchObject({ state: 'done' });
    expect(await row('change-1:note')).toMatchObject({ state: 'pending' });
  });

  it('sends the writes about one thing in the order they were noted, holding the newer while an older one waits', async () => {
    const ref = await code.openChange(await branch());
    const update = (key: string, title: string) =>
      enqueueWrite(
        db,
        {
          connectionId: personalConn,
          operation: 'code.updateChange',
          payload: { ref, patch: { title } },
          key,
          onBehalfOf: ana,
          concerns: { type: 'change', id: change },
        },
        clock,
      );
    await update('title-1', 'Primero');
    await update('title-2', 'Segundo');
    code.failures.failNext('updateChange', new IntegrationError('transient', 'un 502'));

    const first = await dispatch();
    clock.advance(BACKOFF_BASE_MS);
    const second = await dispatch();

    expect(first).toMatchObject({ retried: 1, sent: 0 });
    expect(second.sent).toBe(2);
    expect((await code.getChange(ref)).title).toBe('Segundo');
  });

  describe('unblocking the writes that failed', () => {
    const blockedComment = async () => {
      await comment('work-1:a', 'primero');
      issues.failures.failNext('comment', new IntegrationError('forbidden', 'sin permiso'));
      await dispatch();
    };
    const unblock = (action: 'retry' | 'discard', reason: 'write_failed' | 'write_expired' = 'write_failed') =>
      db.transaction().execute((trx) => unblockWrites(trx, { type: 'work', id: work }, reason, action, { by: beto, clock }));

    it('holds a newer write about the same thing while the failed one has its block open', async () => {
      await blockedComment();
      await comment('work-1:b', 'segundo');

      const held = await dispatch();

      expect(held.sent).toBe(0);
      expect((await row('work-1:b')).state).toBe('pending');
    });

    it('retry sends the failed write again, then the one that waited, and resolves the block saying who did', async () => {
      await blockedComment();
      await comment('work-1:b', 'segundo');

      const rows = await unblock('retry');
      const summary = await dispatch();

      expect(rows).toEqual([(await row('work-1:a')).id]);
      expect(summary.sent).toBe(2);
      expect(issues.world.comments(issue).map((c) => c.body)).toEqual(['primero', 'segundo']);
      expect(await openBlocks()).toEqual([]);
      const resolved = await db.selectFrom('blocks').select(['resolved_by_user_id']).where('reason', '=', 'write_failed').executeTakeFirstOrThrow();
      expect(resolved.resolved_by_user_id).toBe(beto);
      const kinds = (await db.selectFrom('events').select('kind').orderBy('id').execute()).map((e) => e.kind);
      expect(kinds).toEqual(['write.failed', 'block.opened', 'write.retried', 'block.resolved', 'write.sent', 'write.sent']);
    });

    it('discard leaves the failed write out, and the one that waited goes', async () => {
      await blockedComment();
      await comment('work-1:b', 'segundo');

      await unblock('discard');
      await dispatch();

      expect((await row('work-1:a')).state).toBe('failed');
      expect(issues.world.comments(issue).map((c) => c.body)).toEqual(['segundo']);
      expect(await openBlocks()).toEqual([]);
      expect(await db.selectFrom('events').select('kind').where('kind', '=', 'write.discarded').execute()).toHaveLength(1);
    });

    it('counts the day again for the writes that waited, so they do not expire as soon as they go', async () => {
      await blockedComment();
      await comment('work-1:b', 'segundo');
      clock.advance(2 * EXPIRE_MS);

      await unblock('discard');
      const summary = await dispatch();

      expect(summary).toMatchObject({ sent: 1, expired: 0 });
    });

    it('does nothing without that block open', async () => {
      await comment('work-1:a');

      const rows = await unblock('retry');

      expect(rows).toBeNull();
      expect((await row('work-1:a')).state).toBe('pending');
    });
  });

  it('says whether a write is due, for the scheduler', async () => {
    const none = await hasDueWrites(db, clock.now());
    await comment('work-1:plan');

    const due = await hasDueWrites(db, clock.now());
    const before = await hasDueWrites(db, new Date(clock.now().getTime() - 1000));

    expect(none).toBe(false);
    expect(due).toBe(true);
    expect(before).toBe(false);
  });

  it('keeps the child work of each task it gets back, by its task, with its key', async () => {
    const tasks = await db
      .insertInto('tasks')
      .values([
        { work_id: work, position: 1, title: 'La tabla', state: 'pending' },
        { work_id: work, position: 2, title: 'La pantalla', state: 'pending' },
      ])
      .returning(['id', 'position', 'title'])
      .execute();
    await enqueueWrite(
      db,
      {
        connectionId: appConn,
        operation: 'issues.reflectTasks',
        payload: {
          ref: issue,
          tasks: tasks.map((t) => ({
            position: t.position,
            title: t.title,
            state: 'pending' as const,
            change: null,
            key: t.id,
            body: 'Lo que hace',
            dependsOn: [],
          })),
        },
        key: 'tasks-children',
        onBehalfOf: null,
        concerns: { type: 'work', id: work },
      },
      clock,
    );

    const summary = await dispatch();

    const children = issues.world.subWorks(issue);
    expect(summary.sent).toBe(1);
    expect(
      await db.selectFrom('external_refs').select(['entity_id', 'kind', 'external_id', 'key']).where('entity_type', '=', 'task').orderBy('id').execute(),
    ).toEqual(tasks.map((t, i) => ({ entity_id: t.id, kind: 'work', external_id: children[i]!.ref.id, key: children[i]!.key })));
  });

  it('fails an operation the connection does not support without calling it, as a block', async () => {
    const noSubtasks = new FakeIssues({ connectionId: appConn, clock, capabilities: { tasks: 'none', subWorks: false } });
    const ref = noSubtasks.world.createWork({ title: 'El total' });
    await enqueueWrite(
      db,
      {
        connectionId: appConn,
        operation: 'issues.reflectTasks',
        payload: { ref, tasks: [{ position: 1, title: 'El total', state: 'pending', change: null }] },
        key: 'tasks-1',
        onBehalfOf: null,
        concerns: { type: 'work', id: work },
      },
      clock,
    );

    const summary = await dispatch({ registry: registryOf({ [appConn]: { issues: noSubtasks } }, calls) });

    expect(summary.failed).toBe(1);
    expect(calls).toEqual([]);
    expect(await row('tasks-1')).toMatchObject({ state: 'failed' });
    expect((await openBlocks()).map((b) => b.reason)).toEqual(['write_failed']);
    expect((await row('tasks-1')).last_error).toMatch(/^unsupported: /);
  });

  it('signs comments and change bodies only when the actor does not tell ronin apart, naming who asked', async () => {
    const ref = await code.openChange(await branch());
    await comment('app-comment');
    await enqueueWrite(
      db,
      {
        connectionId: personalConn,
        operation: 'issues.comment',
        payload: { ref: personalIssue(), body: 'Hola' },
        key: 'personal-ana',
        onBehalfOf: ana,
        concerns: null,
      },
      clock,
    );
    await enqueueWrite(
      db,
      { connectionId: personalConn, operation: 'code.comment', payload: { ref, body: 'Arreglado' }, key: 'personal-beto', onBehalfOf: beto, concerns: null },
      clock,
    );
    await enqueueWrite(
      db,
      {
        connectionId: personalConn,
        operation: 'code.updateChange',
        payload: { ref, patch: { body: 'Qué cambia' } },
        key: 'personal-body',
        onBehalfOf: null,
        concerns: null,
      },
      clock,
    );
    await enqueueWrite(
      db,
      {
        connectionId: personalConn,
        operation: 'code.setStatus',
        payload: { ref, status: { name: 'ronin', state: 'success' } },
        key: 'personal-status',
        onBehalfOf: ana,
        concerns: null,
      },
      clock,
    );

    await dispatch();

    expect(issues.world.comments(issue).map((c) => c.body)).toEqual(['Listo el plan']);
    expect(personalIssues.world.comments(personalRef!).map((c) => c.body)).toEqual(['Hola\n\n---\n🤖 ronin, a pedido de @ana']);
    expect(code.world.comments(ref).map((c) => c.body)).toEqual(['Arreglado\n\n---\n🤖 ronin, a pedido de Beto']);
    expect((await code.getChange(ref)).body).toBe('Qué cambia\n\n---\n🤖 ronin');
    const actingAs = await db.selectFrom('events').select(['dedupe_key', 'acting_as']).orderBy('dedupe_key').execute();
    expect(actingAs).toEqual([
      { dedupe_key: 'outbox:app-comment', acting_as: 'app' },
      { dedupe_key: 'outbox:personal-ana', acting_as: 'personal' },
      { dedupe_key: 'outbox:personal-beto', acting_as: 'personal' },
      { dedupe_key: 'outbox:personal-body', acting_as: 'personal' },
      { dedupe_key: 'outbox:personal-status', acting_as: 'personal' },
    ]);
  });

  it('takes the profile from the connection when the core does not say it', async () => {
    await enqueueWrite(
      db,
      { connectionId: personalConn, operation: 'issues.comment', payload: { ref: personalIssue(), body: 'Hola' }, key: 'k', onBehalfOf: ana, concerns: null },
      clock,
    );

    expect((await row('k')).acting_as).toBe('personal');
  });

  it('writes nothing to the outbox when the transaction that noted it rolls back', async () => {
    const attempt = db.transaction().execute(async (trx) => {
      await enqueueWrite(
        trx,
        { connectionId: appConn, operation: 'issues.comment', payload: { ref: issue, body: 'x' }, key: 'k', onBehalfOf: ana, concerns: null },
        clock,
      );
      throw new Error('el cambio de estado falló');
    });

    await expect(attempt).rejects.toThrow('el cambio de estado falló');
    expect(await db.selectFrom('outbox').select('id').execute()).toEqual([]);
  });

  let personalRef: ExternalRef | null = null;

  function personalIssue(): ExternalRef {
    personalRef = personalIssues.world.createWork({ title: 'Otro' });

    return personalRef;
  }

  async function branch() {
    const project = { repo: 'contoso/contoso' };
    code.world.push(project, 'main');
    code.world.push(project, 'ronin/12/slice-1');

    return { project, branch: 'ronin/12/slice-1', base: 'main', title: 'El total', body: 'Qué cambia' };
  }
});

// connectionId → the fakes of each role, counting every call as role.method.
function registryOf(byConnection: Record<string, Partial<Roles>>, calls: string[]): IntegrationRegistry {
  return {
    async resolve<R extends WriteRole>(connectionId: string, role: R): Promise<Roles[R]> {
      const integration = byConnection[connectionId]?.[role];
      if (!integration) throw new IntegrationError('not_found', `sin ${role} para la conexión ${connectionId}`);

      return counting(integration, role, calls) as Roles[R];
    },
  };
}

function counting<T extends object>(target: T, role: string, calls: string[]): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof value !== 'function') return value;

      return (...args: unknown[]) => {
        calls.push(`${role}.${String(prop)}`);

        return value.apply(t, args);
      };
    },
  });
}

// The integration, with `method` waiting for `release` after saying it was called.
function gate<T extends object>(target: T, method: string, entered: Deferred<void>, release: Deferred<void>): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (prop !== method || typeof value !== 'function') return value;

      return async (...args: unknown[]) => {
        entered.resolve();
        await release.promise;

        return value.apply(t, args);
      };
    },
  });
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));

  return { promise, resolve };
}
