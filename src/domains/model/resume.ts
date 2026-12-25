import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { DomainError } from '@platform/errors.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { recordEvent } from '@domains/model/work/events.js';
import { isClosedWork } from '@domains/model/work/states.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { moveChange, moveTask, moveWork, settleProgress } from '@domains/model/work/work.js';
import type { Asker, WorkRef, WorkTarget } from './types.js';
import { keepContext } from './work-context.js';
import { writeWorkBase } from './work-base.js';
import { writeWorkRun, type RunChoice } from './work-run.js';
import { createTask, lookupWork, taskAt, userOf } from './writes-rows.js';
import { resetWorkAttempts } from './writes-steps.js';
import { enqueueDelegatedAssign } from './writes-tracker.js';
import type { ModelWrites } from './writes.js';

// A work done or discarded, taken up again by a person (#1423), once its
// issue is open again in its tracker. It's the same work: what merged stays,
// its open pull request goes on, and a part whose pull request was closed
// without merging is discarded and done again as a new one, which has its
// own branch. Only a person does it: reopening the issue starts nothing.

export const NOTHING_LEFT = 'Ya se hicieron todas sus partes: lo que falta va en un issue nuevo';

export interface ClosedWorkView {
  as: 'done' | 'discarded';
  // The pull request it left open, by its number: it goes on with it, and there's no branch to start from.
  onChange?: number;
  // Why it can't be taken up again.
  stop?: string;
}

interface Options {
  planned?: boolean;
  planPending?: string;
  // A direct issue's fix is done from this part on: the ones before are of the times it had ended.
  fixAt?: number;
}

// Whether it goes by a spec's plan, and not as a direct issue (trackingIssueOf).
const isPlanned = (work: { origin: string; options: unknown }) => work.origin === 'spec' || (work.options as Options | null)?.planned === true;
const isFinished = (task: { state: string }) => task.state === 'merged' || task.state === 'discarded';

// Whether a part is one of the work now, for what shows its parts: not one
// done again as another, nor a direct issue's fix from before it was taken up again.
export const isShownPart = (part: { position: number; state: string }, options: unknown) =>
  part.state !== 'discarded' && part.position >= ((options as Options | null)?.fixAt ?? 1);

// The same, as a condition on `tasks` and `works`.
export const shownParts = sql<boolean>`(tasks.state != 'discarded' and tasks.position >= coalesce((works.options->>'fixAt')::int, 1))`;

// How a work ended, or null for one that goes on.
export async function closedWorkView(db: Querier, workId: string): Promise<ClosedWorkView | null> {
  const work = await db.selectFrom('works').select(['state', 'origin', 'options']).where('id', '=', workId).executeTakeFirst();
  if (!work || !isClosedWork(work.state)) return null;

  const tasks = await tasksOf(db, workId);
  const left = tasks.filter((t) => !isFinished(t));
  const change = left.find((t) => t.changeState === 'open')?.pr;
  const done = isPlanned(work) && tasks.length > 0 && !left.length && !(work.options as Options).planPending;

  return {
    as: work.state as 'done' | 'discarded',
    ...(change ? { onChange: Number(change.slice(change.lastIndexOf('#') + 1)) } : {}),
    ...(done ? { stop: NOTHING_LEFT } : {}),
  };
}

function tasksOf(db: Querier, workId: string) {
  return db
    .selectFrom('tasks')
    .leftJoin('changes', 'changes.id', 'tasks.change_id')
    .leftJoin('external_refs as ref', (join) =>
      join.onRef('ref.entity_id', '=', 'tasks.change_id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
    )
    .select([
      'tasks.id',
      'tasks.position',
      'tasks.title',
      'tasks.body',
      'tasks.depends_on',
      'tasks.covers',
      'tasks.state',
      'tasks.change_id',
      'changes.state as changeState',
      'ref.external_id as pr',
    ])
    .where('tasks.work_id', '=', workId)
    .orderBy('tasks.position')
    .execute();
}

type Task = Awaited<ReturnType<typeof tasksOf>>[number];

export interface ResumeOptions {
  base?: string;
  run?: RunChoice;
  context?: string;
}

// Delegated by a person: taken up again when it had ended.
export async function delegateWork(db: Db, model: ModelWrites, repo: string, target: WorkTarget, by: string, opts: ResumeOptions = {}): Promise<void> {
  const work = await lookupWork(db, repo, target);
  const ended = work && (await closedWorkView(db, work.id));
  if (!work || !ended) return model.delegate(target, by, ...(Object.keys(opts).length ? [opts] : []));

  await resumeWork(db, model, work, target, by, opts);
}

async function resumeWork(db: Db, model: ModelWrites, work: WorkRef, target: WorkTarget, by: string, opts: ResumeOptions): Promise<void> {
  // Read before writing: nobody followed its pull requests since it ended.
  const [ended, assigning] = await Promise.all([endedChanges(db, work.id), model.assigning(work)]);

  await model.on(target, 'que se retoma', async (trx) => {
    const user = await userOf(trx, by);
    const ctx: EventContext = { source: 'dashboard', onBehalfOf: user };
    const row = await trx.selectFrom('works').select(['state', 'origin', 'title', 'closed_at']).where('id', '=', work.id).forUpdate().executeTakeFirstOrThrow();
    if (!isClosedWork(row.state)) throw new DomainError('Alguien ya lo retomó.', { status: 409 });

    for (const change of ended) await endChange(trx, ctx, change);
    const view = await closedWorkView(trx, work.id);
    if (view?.stop) throw new DomainError(`${view.stop}.`, { status: 409 });

    const { options } = await trx
      .updateTable('works')
      .set({ options: sql`options - 'paused' - 'partStarting'` })
      .where('id', '=', work.id)
      .returning('options')
      .executeTakeFirstOrThrow();
    const planned = isPlanned({ origin: row.origin, options });
    // Asked for again from now: a run of the plan from before it ended isn't this one's.
    if ((options as Options).planPending)
      await trx
        .updateTable('works')
        .set({ options: sql`options || ${JSON.stringify({ planPending: new Date().toISOString() })}::jsonb` })
        .where('id', '=', work.id)
        .execute();

    await redoClosedParts(trx, ctx, work);
    if (!planned) await addFix(trx, ctx, work, row.title);
    await resetWorkAttempts(trx, ctx, work);
    if (row.closed_at) await skipOldWaits(trx, work, row.closed_at, by);

    // A direct issue starts as any delegated one; a planned one goes on with its parts.
    const to: WorkState = planned ? 'in_progress' : 'ready';
    await moveWork(trx, ctx, work.id, to, { payload: { by, resumed: true, ...(opts.base ? { base: opts.base } : {}) }, resume: true });
    // Its open pull request keeps the branch it was opened on.
    if (!view?.onChange) await writeWorkBase(trx, work.id, opts.base ? { branch: opts.base } : null);
    await writeWorkRun(trx, work.id, opts.run);
    if (opts.context) await keepContext(trx, work, { text: opts.context, by });
    if (planned) await settleProgress(trx, ctx, work.id);

    const asker: Asker = { login: by };
    await enqueueDelegatedAssign(trx, work, asker, user, assigning);
  });
}

interface EndedChange {
  id: string;
  state: 'merged' | 'closed';
}

// The changes the model still has open that merged or closed since.
async function endedChanges(db: Db, workId: string): Promise<EndedChange[]> {
  const open = await db
    .selectFrom('changes')
    .innerJoin('external_refs as ref', (join) =>
      join.onRef('ref.entity_id', '=', 'changes.id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
    )
    .select(['changes.id', 'ref.connection_id', 'ref.external_id', 'ref.url'])
    .where('changes.work_id', '=', workId)
    .where('changes.state', '=', 'open')
    .execute();

  const read = await Promise.all(
    open.map(async (row) => {
      const code = await connectionRegistry().resolve(row.connection_id, 'code');
      const ref: ExternalRef = { connectionId: row.connection_id, kind: 'change', id: row.external_id, ...(row.url ? { url: row.url } : {}) };
      const [change] = await code.getChanges([ref]);

      return { id: row.id, state: change!.state };
    }),
  );

  return read.filter((c): c is EndedChange => c.state !== 'open');
}

async function endChange(trx: Querier, ctx: EventContext, change: EndedChange): Promise<void> {
  await moveChange(trx, ctx, change.id, change.state);
  if (change.state !== 'merged') return;

  const task = await trx.selectFrom('tasks').select(['id', 'state']).where('change_id', '=', change.id).executeTakeFirst();
  if (task && !isFinished(task)) await moveTask(trx, ctx, task.id, 'merged');
}

// A part whose pull request was closed is discarded, and done again right
// after the last one that has a pull request: the ones that never started
// move after it, so the plan keeps its order and no branch is used twice.
async function redoClosedParts(trx: Querier, ctx: EventContext, work: WorkRef): Promise<void> {
  const tasks = await tasksOf(trx, work.id);
  // Its run was cut before leaving a pull request: it starts over.
  for (const task of tasks) if (task.change_id === null && task.state === 'in_progress') await moveTask(trx, ctx, task.id, 'pending');

  const closed = tasks.filter((t) => !isFinished(t) && t.changeState === 'closed');
  if (!closed.length) return;

  const isNew = (t: Task) => t.change_id === null && !isFinished(t);
  const last = Math.max(...tasks.filter((t) => !isNew(t)).map((t) => t.position));
  const moved = new Map(closed.map((t, i) => [t.position, last + 1 + i]));
  const after = tasks.filter((t) => isNew(t) && t.position > last);
  for (const task of after) moved.set(task.position, task.position + closed.length);
  const dependsOn = (task: Task) => task.depends_on.map((n) => moved.get(n) ?? n);

  // The last one first: two never have the same number.
  for (const task of tasks.filter(isNew).reverse()) {
    const position = moved.get(task.position) ?? task.position;
    await trx
      .updateTable('tasks')
      .set({ position, depends_on: JSON.stringify(dependsOn(task)), updated_at: new Date().toISOString() })
      .where('id', '=', task.id)
      .execute();
    await recordEvent(trx, ctx, { entity: { type: 'task', id: task.id }, kind: 'task.updated', payload: { work: work.id, position } });
  }

  for (const task of closed) {
    const position = moved.get(task.position)!;
    await moveTask(trx, ctx, task.id, 'discarded', { payload: { redoneAs: position } });
    await createTask(trx, ctx, work, position, task.title, { body: task.body, dependsOn: dependsOn(task), covers: task.covers });

    // Its own issue in the tracker, if it has one, is the new part's.
    const again = await taskAt(trx, work.externalId, work, position - 1);
    await trx
      .updateTable('external_refs')
      .set({ entity_id: again!.id })
      .where('entity_type', '=', 'task')
      .where('entity_id', '=', task.id)
      .where('kind', '=', 'work')
      .execute();
  }
}

// A direct issue whose fix merged is fixed again. One that never had its
// task gets it as it starts (ModelWrites.seedTask).
async function addFix(trx: Querier, ctx: EventContext, work: WorkRef, title: string): Promise<void> {
  const tasks = await tasksOf(trx, work.id);
  if (!tasks.length) return;

  const last = tasks.at(-1)!;
  const again = isFinished(last);
  if (again) await createTask(trx, ctx, work, last.position + 1, `Fix — ${title}`);
  const fixAt = again ? last.position + 1 : last.position;
  await trx
    .updateTable('works')
    .set({ options: sql`options || ${JSON.stringify({ fixAt })}::jsonb` })
    .where('id', '=', work.id)
    .execute();
}

// Delegated with others before it ended (#1146), it no longer waits for
// them. A group made since, to take it up again, keeps its order.
async function skipOldWaits(trx: Querier, work: WorkRef, closedAt: Date, by: string): Promise<void> {
  await trx
    .updateTable('work_waits')
    .set({ skipped_at: new Date().toISOString(), skipped_by: by })
    .where('external_id', '=', work.externalId)
    .where('skipped_at', 'is', null)
    .where('group_id', 'in', (eb) =>
      eb
        .selectFrom('work_group_items as item')
        .innerJoin('work_groups', 'work_groups.id', 'item.group_id')
        .select('work_groups.id')
        .where('item.connection_id', '=', work.connectionId)
        .where('item.external_id', '=', work.externalId)
        .where('work_groups.created_at', '<', closedAt),
    )
    .execute();
}
