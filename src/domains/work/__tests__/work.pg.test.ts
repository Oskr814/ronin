import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { openBlock, openBlocksOf, resolveBlock, resolveDueBlocks } from '../blocks.js';
import type { EventContext } from '../events.js';
import { InvalidMoveError } from '../states.js';
import { moveChange, moveTask, moveWork } from '../work.js';

// The core's moves and blocks (#501, §3) against a real Postgres: what each
// writes, the event it leaves, and what it refuses.
describe.skipIf(!TEST_DATABASE_URL)('the core of the model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let ana: string;
  let work: string;
  let task: string;
  let change: string;
  const ctx: EventContext = { source: 'planner', at: new Date('2026-11-13T12:00:00Z') };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'blocks', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'users'] as const) {
      await db.deleteFrom(table).execute();
    }

    ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const project = (
      await db.insertInto('projects').values({ workspace_id: workspace, repo: 'contoso/contoso', config: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'El total', origin: 'assigned', state: 'ready', options: '{}' })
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
    task = (
      await db.insertInto('tasks').values({ work_id: work, position: 1, title: 'El total con IVA', state: 'pending' }).returning('id').executeTakeFirstOrThrow()
    ).id;
  });

  const events = () =>
    db.selectFrom('events').select(['source', 'entity_type', 'entity_id', 'kind', 'payload', 'on_behalf_of_user_id']).orderBy('id').execute();

  describe('moves', () => {
    it('moves a work and leaves a work.state event with from and to', async () => {
      const moved = await db.transaction().execute((trx) => moveWork(trx, { ...ctx, onBehalfOf: ana }, work, 'in_progress', { payload: { run: '7' } }));

      const row = await db.selectFrom('works').select(['state', 'closed_at']).where('id', '=', work).executeTakeFirstOrThrow();
      expect(moved).toEqual({ from: 'ready', to: 'in_progress', moved: true });
      expect(row).toEqual({ state: 'in_progress', closed_at: null });
      expect(await events()).toEqual([
        {
          source: 'planner',
          entity_type: 'work',
          entity_id: work,
          kind: 'work.state',
          payload: { run: '7', from: 'ready', to: 'in_progress' },
          on_behalf_of_user_id: ana,
        },
      ]);
    });

    it('closes a work that gets to done', async () => {
      await db.updateTable('works').set({ state: 'in_review' }).where('id', '=', work).execute();

      await moveWork(db, ctx, work, 'done');

      const row = await db.selectFrom('works').select('closed_at').where('id', '=', work).executeTakeFirstOrThrow();
      expect(row.closed_at?.toISOString()).toBe('2026-11-13T12:00:00.000Z');
    });

    it('moving to the state it is in writes nothing', async () => {
      const moved = await moveWork(db, ctx, work, 'ready');

      expect(moved).toEqual({ from: 'ready', to: 'ready', moved: false });
      expect(await events()).toEqual([]);
    });

    it('refuses a move the state machine does not allow, writing nothing', async () => {
      const move = moveWork(db, ctx, work, 'new');

      await expect(move).rejects.toBeInstanceOf(InvalidMoveError);
      expect((await db.selectFrom('works').select('state').where('id', '=', work).executeTakeFirstOrThrow()).state).toBe('ready');
      expect(await events()).toEqual([]);
    });

    it('moves a task and a change, each with its event', async () => {
      await moveTask(db, ctx, task, 'in_progress');
      await moveChange(db, ctx, change, 'merged');

      expect((await events()).map((e) => [e.kind, e.payload])).toEqual([
        ['task.state', { work, from: 'pending', to: 'in_progress' }],
        ['change.state', { from: 'open', to: 'merged' }],
      ]);
      await expect(moveChange(db, ctx, change, 'open')).rejects.toBeInstanceOf(InvalidMoveError);
    });
  });

  describe('blocks', () => {
    const on = () => ({ type: 'work' as const, id: work });

    it('opens a block, and the same reason again brings it up to date', async () => {
      const first = await openBlock(db, ctx, { on: on(), reason: 'needs_info', detail: 'falta el diseño', unblock: { ask: 'diseño' } });
      const again = await openBlock(db, ctx, { on: on(), reason: 'needs_info', detail: 'falta el texto', unblock: { ask: 'texto' } });

      expect(first.created).toBe(true);
      expect(again).toEqual({ id: first.id, created: false });
      expect(await openBlocksOf(db, on())).toMatchObject([{ id: first.id, reason: 'needs_info', detail: 'falta el texto', unblock: { ask: 'texto' } }]);
      expect((await events()).map((e) => e.kind)).toEqual(['block.opened', 'block.updated']);
    });

    it('adds to a list of unblock instead of replacing it, with append', async () => {
      const block = { on: on(), reason: 'write_failed', detail: 'x', append: 'outbox' };

      await openBlock(db, ctx, { ...block, unblock: { outbox: [{ id: '1' }], note: 'a' } });
      await openBlock(db, ctx, { ...block, unblock: { outbox: [{ id: '2' }], note: 'b' } });

      expect((await openBlocksOf(db, on()))[0]!.unblock).toEqual({ outbox: [{ id: '1' }, { id: '2' }], note: 'b' });
    });

    it('resolves the open block of a reason, saying who did', async () => {
      const { id } = await openBlock(db, ctx, { on: on(), reason: 'needs_info', detail: null, unblock: {} });

      const resolved = await resolveBlock(db, ctx, on(), 'needs_info', { by: ana });
      const none = await resolveBlock(db, ctx, on(), 'needs_info');

      const row = await db.selectFrom('blocks').select(['resolved_at', 'resolved_by_user_id']).where('id', '=', id).executeTakeFirstOrThrow();
      expect(resolved).toBe(id);
      expect(none).toBeNull();
      expect(row).toEqual({ resolved_at: ctx.at, resolved_by_user_id: ana });
      expect((await events()).at(-1)).toMatchObject({ kind: 'block.resolved', payload: { block: id, reason: 'needs_info' } });
    });

    it('a block with unblock.resolveAt resolves itself once that time comes', async () => {
      await openBlock(db, ctx, { on: on(), reason: 'quota_exhausted', detail: null, unblock: { resolveAt: '2026-11-13T15:00:00.000Z' } });
      await openBlock(db, ctx, { on: on(), reason: 'labeled', detail: null, unblock: { source: 'repo_state', at: '2026-11-13T10:00:00.000Z' } });

      const early = await resolveDueBlocks(db, { source: 'planner', at: new Date('2026-11-13T14:59:59Z') });
      const due = await resolveDueBlocks(db, { source: 'planner', at: new Date('2026-11-13T15:00:00Z') });

      expect(early).toBe(0);
      expect(due).toBe(1);
      expect((await openBlocksOf(db, on())).map((b) => b.reason)).toEqual(['labeled']);
      expect((await events()).at(-1)).toMatchObject({ kind: 'block.resolved', payload: { reason: 'quota_exhausted', due: true } });
    });
  });
});
