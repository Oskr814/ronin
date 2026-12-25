import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { resolveBlock } from '@domains/model/work/blocks.js';
import { recordEvent } from '@domains/model/work/events.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { moveWork, settleProgress } from '@domains/model/work/work.js';
import { InvalidMoveError } from '@domains/model/work/states.js';
import { NON_STOPPING_BLOCK_REASONS } from './keys.js';
import { createTask } from './writes-rows.js';
import { WORKING } from './constants.js';
import type { ClosedAs, ModelSlice, PlannedSlice, WorkPause, WorkRef, WorkTechnical } from './types.js';

// The steps of the model's writes that are more than a line (writes.ts):
// each runs inside the write's transaction, on the work it found.

// propose(): the work's technical proposal, in its options, replacing the
// one before.
export async function setTechnical(trx: Querier, ctx: EventContext, work: WorkRef, technical: WorkTechnical): Promise<void> {
  await trx
    .updateTable('works')
    .set({ options: sql`options || ${JSON.stringify({ technical })}::jsonb` })
    .where('id', '=', work.id)
    .execute();

  await recordEvent(trx, ctx, {
    entity: { type: 'work', id: work.id },
    kind: 'work.proposed',
    payload: { scope: technical.estimate.scope, app: technical.app, files: technical.proposal.files.length },
  });
}

// The work's technical proposal, if a run left one.
export async function technicalOf(db: Querier, workId: string): Promise<WorkTechnical | null> {
  const row = await db.selectFrom('works').select('options').where('id', '=', workId).executeTakeFirst();
  const options = row?.options as { technical?: WorkTechnical; autonomy?: WorkTechnical['level'] } | undefined;
  const technical = options?.technical;
  if (!technical?.proposal || !technical.estimate) return null;

  return options?.autonomy ? { ...technical, level: options.autonomy } : technical;
}

// A plan's slices: a title alone has no detail.
export type PlanSlices = Array<string | PlannedSlice>;

// A work that goes by a spec's plan, whatever its origin: the tick no longer
// takes it as a direct issue (trackingIssueOf), and a plan cut before its
// slices runs again (#1093).
export async function markPlanned(db: Querier, workId: string): Promise<void> {
  await db
    .updateTable('works')
    .set({ options: sql`options || '{"planned": true}'::jsonb` })
    .where('id', '=', workId)
    .execute();
}

// awaitPlan(): the work goes by a plan that hasn't left its slices yet
// (`planPending`, since when), and its tasks from before without a change go: the plan
// is the one that counts. The ones with a change stay as they are, and the
// plan's slices come after them (`planBase`, the last one's position).
export async function startAwaitingPlan(trx: Querier, ctx: EventContext, work: WorkRef): Promise<void> {
  const have = await trx.selectFrom('tasks').select(['id', 'position', 'change_id', 'state']).where('work_id', '=', work.id).execute();
  const stale = have.filter((t) => t.change_id === null && (t.state === 'pending' || t.state === 'in_progress'));
  for (const task of stale) await removeTask(trx, ctx, work, task);

  const planBase = Math.max(0, ...have.filter((t) => !stale.includes(t)).map((t) => t.position));
  await trx
    .updateTable('works')
    .set({ options: sql`options || ${JSON.stringify({ planned: true, planPending: new Date().toISOString(), planBase })}::jsonb` })
    .where('id', '=', work.id)
    .execute();

  await settleProgress(trx, ctx, work.id);
}

async function removeTask(trx: Querier, ctx: EventContext, work: WorkRef, task: { id: string; position: number }): Promise<void> {
  await trx.deleteFrom('tasks').where('id', '=', task.id).execute();
  await recordEvent(trx, ctx, { entity: { type: 'task', id: task.id }, kind: 'task.removed', payload: { work: work.id, position: task.position } });
}

// planTasks(): the work planned, and its tasks as the plan's slices, by
// position, after the tasks from before the plan (startAwaitingPlan). A task
// already there keeps its state and its change, and its title and detail
// follow; one past the plan's that never had a change goes.
export async function syncPlanTasks(trx: Querier, ctx: EventContext, work: WorkRef, slices: PlanSlices): Promise<void> {
  const { options } = await trx
    .updateTable('works')
    .set({ options: sql`(options || '{"planned": true}'::jsonb) - 'planPending'` })
    .where('id', '=', work.id)
    .returning('options')
    .executeTakeFirstOrThrow();
  const base = (options as { planBase?: number }).planBase ?? 0;

  const have = await trx
    .selectFrom('tasks')
    .select(['id', 'position', 'title', 'body', 'depends_on', 'covers', 'change_id', 'state'])
    .where('work_id', '=', work.id)
    .execute();
  const planned = slices.map((s): PlannedSlice =>
    typeof s === 'string' ? { title: s, body: null, dependsOn: [] } : { ...s, dependsOn: s.dependsOn.map((n) => base + n) },
  );

  for (const [i, slice] of planned.entries()) {
    const position = base + i + 1;
    const current = have.find((t) => t.position === position);
    if (!current) {
      await createTask(trx, ctx, work, position, slice.title, slice);
      continue;
    }
    const covers = slice.covers ?? [];
    if (current.title === slice.title && current.body === slice.body && sameList(current.depends_on, slice.dependsOn) && sameList(current.covers, covers))
      continue;

    await trx
      .updateTable('tasks')
      .set({
        title: slice.title,
        body: slice.body,
        depends_on: JSON.stringify(slice.dependsOn),
        covers: JSON.stringify(covers),
        updated_at: new Date().toISOString(),
      })
      .where('id', '=', current.id)
      .execute();
    await recordEvent(trx, ctx, { entity: { type: 'task', id: current.id }, kind: 'task.updated', payload: { work: work.id, position } });
  }

  for (const extra of have.filter((t) => t.position > base + planned.length && t.change_id === null && t.state === 'pending')) {
    await removeTask(trx, ctx, work, extra);
  }
}

const sameList = <T>(a: T[], b: T[]) => a.length === b.length && a.every((n, i) => n === b[i]);

export async function readSlices(db: Db, workId: string): Promise<ModelSlice[]> {
  const rows = await db
    .selectFrom('tasks')
    .leftJoin('external_refs as ref', (join) =>
      join.onRef('ref.entity_id', '=', 'tasks.change_id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
    )
    .select(['tasks.position', 'tasks.title', 'tasks.body', 'tasks.depends_on', 'tasks.state', 'ref.external_id'])
    .where('tasks.work_id', '=', workId)
    .orderBy('tasks.position')
    .execute();

  return rows.map((r) => ({
    index: r.position - 1,
    title: r.title,
    checked: r.state === 'merged',
    ...(r.state === 'discarded' ? { discarded: true as const } : {}),
    prNumber: r.external_id ? Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)) : null,
    ...(r.body !== null ? { detail: { body: r.body, dependsOn: r.depends_on } } : {}),
  }));
}

export async function incrementWorkAttempts(trx: Querier, ctx: EventContext, work: WorkRef): Promise<number> {
  const { attempts } = await trx
    .updateTable('works')
    .set((eb) => ({ attempts: eb('attempts', '+', 1), updated_at: new Date().toISOString() }))
    .where('id', '=', work.id)
    .returning('attempts')
    .executeTakeFirstOrThrow();
  await recordEvent(trx, ctx, { entity: { type: 'work', id: work.id }, kind: 'work.attempts', payload: { attempts } });
  return attempts;
}

export async function resetWorkAttempts(trx: Querier, ctx: EventContext, work: WorkRef): Promise<void> {
  const updated = await trx
    .updateTable('works')
    .set({ attempts: 0, updated_at: new Date().toISOString() })
    .where('id', '=', work.id)
    .where('attempts', '!=', 0)
    .executeTakeFirst();
  if (updated.numUpdatedRows > 0n) await recordEvent(trx, ctx, { entity: { type: 'work', id: work.id }, kind: 'work.attempts', payload: { attempts: 0 } });
}

export async function addChangeAttempts(trx: Querier, ctx: EventContext, changeId: string, delta: 1 | -1): Promise<number> {
  const row = await trx
    .updateTable('changes')
    .set((eb) => ({ attempts: eb.fn('greatest', [eb('attempts', '+', delta), eb.lit(0)]), updated_at: new Date().toISOString() }))
    .where('id', '=', changeId)
    .returning('attempts')
    .executeTakeFirstOrThrow();
  await recordEvent(trx, ctx, { entity: { type: 'change', id: changeId }, kind: 'change.attempts', payload: { attempts: row.attempts } });
  return row.attempts;
}

export async function claimRunner(trx: Querier, ctx: EventContext, work: WorkRef, runnerId: string): Promise<boolean> {
  const row = await trx.selectFrom('works').select('runner_id').where('id', '=', work.id).forUpdate().executeTakeFirstOrThrow();
  if (row.runner_id === runnerId) return true;
  if (row.runner_id !== null) return false;

  await trx.updateTable('works').set({ runner_id: runnerId, updated_at: new Date().toISOString() }).where('id', '=', work.id).execute();
  await recordEvent(trx, ctx, { entity: { type: 'work', id: work.id }, kind: 'work.runner', payload: { runner: runnerId } });
  return true;
}

export async function releaseRunner(trx: Querier, ctx: EventContext, work: WorkRef, runnerId: string): Promise<void> {
  const updated = await trx
    .updateTable('works')
    .set({ runner_id: null, updated_at: new Date().toISOString() })
    .where('id', '=', work.id)
    .where('runner_id', '=', runnerId)
    .where(({ or, eb, exists, selectFrom }) =>
      or([
        eb('state', 'not in', WORKING),
        exists(
          selectFrom('blocks')
            .select('blocks.id')
            .whereRef('blocks.entity_id', '=', 'works.id')
            .where('blocks.entity_type', '=', 'work')
            .where('blocks.resolved_at', 'is', null)
            .where('blocks.reason', 'not in', NON_STOPPING_BLOCK_REASONS),
        ),
      ]),
    )
    .executeTakeFirst();
  if (updated.numUpdatedRows > 0n) await recordEvent(trx, ctx, { entity: { type: 'work', id: work.id }, kind: 'work.runner', payload: { runner: null } });
}

// close(): its blocks resolved, closed as `as`, and its runner let go.
export async function closeWork(trx: Querier, ctx: EventContext, work: WorkRef, as: ClosedAs, by: string | null, user: string | null): Promise<void> {
  // The core lets a work never delegated end done, for one the team closed in the tracker (ingest.ts);
  // from the dashboard, one that didn't start yet can only be discarded.
  const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
  if (state === 'new' && as === 'done') throw new InvalidMoveError('work', state, as);

  const open = await trx
    .selectFrom('blocks')
    .select('reason')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('resolved_at', 'is', null)
    .execute();
  for (const { reason } of open) await resolveBlock(trx, ctx, { type: 'work', id: work.id }, reason, { by: user, payload: { closed: as } });

  await moveWork(trx, ctx, work.id, as, { payload: { by } });
  await trx.updateTable('works').set({ runner_id: null }).where('id', '=', work.id).where('runner_id', 'is not', null).execute();
}

// finishMerged(): done when every task is merged or discarded, and no plan
// has yet to leave its slices.
export async function finishIfMerged(trx: Querier, ctx: EventContext, work: WorkRef): Promise<string | null> {
  const { state, options } = await trx.selectFrom('works').select(['state', 'options']).where('id', '=', work.id).executeTakeFirstOrThrow();
  if (!WORKING.includes(state) || (options as { planPending?: string }).planPending) return null;

  const tasks = await trx.selectFrom('tasks').select('state').where('work_id', '=', work.id).execute();
  if (tasks.length === 0 || tasks.some((t) => t.state !== 'merged' && t.state !== 'discarded')) return null;

  const open = await trx
    .selectFrom('blocks')
    .select('reason')
    .distinct()
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('resolved_at', 'is', null)
    .execute();
  for (const { reason } of open) await resolveBlock(trx, ctx, { type: 'work', id: work.id }, reason, { payload: { merged: true } });

  await moveWork(trx, ctx, work.id, 'done', { payload: { merged: true } });
  await trx.updateTable('works').set({ runner_id: null }).where('id', '=', work.id).where('runner_id', 'is not', null).execute();

  return work.id;
}

export async function stoppingBlock(db: Db, workId: string): Promise<string | null> {
  const block = await db
    .selectFrom('blocks')
    .select('reason')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', workId)
    .where('resolved_at', 'is', null)
    .where('reason', 'not in', NON_STOPPING_BLOCK_REASONS)
    .executeTakeFirst();

  return block?.reason ?? null;
}

// Paused by a person, or resumed (#973): the work's options, and its event.
export async function setPaused(trx: Querier, ctx: EventContext, work: WorkRef, pause: WorkPause | null, by: string | null): Promise<void> {
  const options = pause ? sql<string>`options || ${JSON.stringify({ paused: pause })}::jsonb` : sql<string>`options - 'paused'`;
  await trx.updateTable('works').set({ options }).where('id', '=', work.id).execute();

  await recordEvent(trx, ctx, {
    entity: { type: 'work', id: work.id },
    kind: pause ? 'work.paused' : 'work.resumed',
    payload: pause ? { ...pause } : { by },
  });
}

export async function pauseOf(db: Querier, workId: string): Promise<WorkPause | null> {
  const row = await db.selectFrom('works').select('options').where('id', '=', workId).executeTakeFirst();

  return (row?.options as { paused?: WorkPause } | undefined)?.paused ?? null;
}
