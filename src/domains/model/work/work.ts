import type { ChangeState, TaskState, WorkState } from '@platform/db/schema.js';
import { recordEvent } from './events.js';
import type { EventContext, Querier } from './types.js';
import { InvalidMoveError, canMoveChange, canMoveTask, canMoveWork, isClosedWork } from './states.js';

// The core's moves of the own model (#501, §3): only it changes the state of
// a work, a task or a change, inside the caller's transaction, and every
// move leaves its event (work.state, task.state, change.state, with from
// and to). The integrations propose (a merge arrived, the issue was closed)
// and the core decides. A move to the state it's already in does nothing;
// one the state machine doesn't allow throws InvalidMoveError.

export interface Moved<S> {
  from: S;
  to: S;
  // false when it was already there: nothing written.
  moved: boolean;
}

export interface MoveOptions {
  // More for the event: why (a merge, a person's order), which run.
  payload?: Record<string, unknown>;
  // A person takes up again one that had ended (resume.ts): without it, one done or discarded doesn't move.
  resume?: true;
}

export async function moveWork(trx: Querier, ctx: EventContext, workId: string, to: WorkState, opts: MoveOptions = {}): Promise<Moved<WorkState>> {
  const row = await trx.selectFrom('works').select('state').where('id', '=', workId).forUpdate().executeTakeFirst();
  if (!row) throw new Error(`no hay un trabajo ${workId}`);
  if (row.state === to) return { from: to, to, moved: false };
  if (!canMoveWork(row.state, to) || (isClosedWork(row.state) && !opts.resume)) throw new InvalidMoveError('work', row.state, to);

  const at = ctx.at ?? new Date();
  await trx
    .updateTable('works')
    .set({ state: to, updated_at: at.toISOString(), closed_at: isClosedWork(to) ? at : null })
    .where('id', '=', workId)
    .execute();
  await recordEvent(trx, ctx, { entity: { type: 'work', id: workId }, kind: 'work.state', payload: { ...opts.payload, from: row.state, to } });

  return { from: row.state, to, moved: true };
}

export async function moveTask(trx: Querier, ctx: EventContext, taskId: string, to: TaskState, opts: MoveOptions = {}): Promise<Moved<TaskState>> {
  const row = await trx.selectFrom('tasks').select(['state', 'work_id']).where('id', '=', taskId).forUpdate().executeTakeFirst();
  if (!row) throw new Error(`no hay una tarea ${taskId}`);
  if (row.state === to) return { from: to, to, moved: false };
  if (!canMoveTask(row.state, to)) throw new InvalidMoveError('task', row.state, to);

  await trx
    .updateTable('tasks')
    .set({ state: to, updated_at: (ctx.at ?? new Date()).toISOString() })
    .where('id', '=', taskId)
    .execute();
  await recordEvent(trx, ctx, {
    entity: { type: 'task', id: taskId },
    kind: 'task.state',
    payload: { ...opts.payload, work: row.work_id, from: row.state, to },
  });

  return { from: row.state, to, moved: true };
}

export async function moveChange(trx: Querier, ctx: EventContext, changeId: string, to: ChangeState, opts: MoveOptions = {}): Promise<Moved<ChangeState>> {
  const row = await trx.selectFrom('changes').select('state').where('id', '=', changeId).forUpdate().executeTakeFirst();
  if (!row) throw new Error(`no hay un cambio ${changeId}`);
  if (row.state === to) return { from: to, to, moved: false };
  if (!canMoveChange(row.state, to)) throw new InvalidMoveError('change', row.state, to);

  await trx
    .updateTable('changes')
    .set({ state: to, updated_at: (ctx.at ?? new Date()).toISOString() })
    .where('id', '=', changeId)
    .execute();
  await recordEvent(trx, ctx, { entity: { type: 'change', id: changeId }, kind: 'change.state', payload: { ...opts.payload, from: row.state, to } });

  return { from: row.state, to, moved: true };
}

// A work being worked on is in review when every task still to merge has
// its change open and out of draft, waiting on people; otherwise in
// progress (§3). Moves it if that changed; a work in any other state is
// left alone. With every task merged or discarded it stays as it is: what
// closes it comes next, and an in progress in between would go out to the
// tracker and open its issue again for a moment (a Linear issue its merge
// had closed, #773). Returns the move, or null when it didn't move.
export async function settleProgress(trx: Querier, ctx: EventContext, workId: string, opts: MoveOptions = {}): Promise<Moved<WorkState> | null> {
  const work = await trx.selectFrom('works').select('state').where('id', '=', workId).executeTakeFirst();
  if (work?.state !== 'in_progress' && work?.state !== 'in_review') return null;

  const tasks = await trx
    .selectFrom('tasks')
    .leftJoin('changes', 'changes.id', 'tasks.change_id')
    .select(['tasks.state as state', 'changes.state as changeState', 'changes.draft as draft'])
    .where('tasks.work_id', '=', workId)
    .execute();
  const left = tasks.filter((t) => t.state !== 'merged' && t.state !== 'discarded');
  if (tasks.length > 0 && left.length === 0) return null;

  const waiting = left.length > 0 && left.every((t) => t.changeState === 'open' && t.draft === false);

  return moveWork(trx, ctx, workId, waiting ? 'in_review' : 'in_progress', opts);
}
