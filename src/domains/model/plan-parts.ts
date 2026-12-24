import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { liveSlices } from '@platform/agents/runs-store.js';
import { recordEvent } from '@domains/model/work/events.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { isClosedWork } from '@domains/model/work/states.js';
import { settleProgress } from '@domains/model/work/work.js';
import type { WorkRef, WorkTarget } from './types.js';
import { createTask, lookupWork, userOf } from './writes-rows.js';
import type { ModelWrites } from './writes.js';

// The parts of a plan already made, changed one at a time (#1241): a person
// asks for it in the chat, and confirms it. Only a part that didn't start
// changes, and none that did moves: a part's branch goes by its number
// (stack.ts), so a started one keeps its own.

export interface PlanPart {
  id: string;
  // From 1, as people name it.
  position: number;
  title: string;
  // Null in a plan that left only titles.
  body: string | null;
  // The parts it needs, by their number.
  dependsOn: number[];
  // The spec's requirements it covers (#1355).
  covers: string[];
  // It ended, has a pull request, or ronin is on it.
  started: boolean;
}

export interface Plan {
  workId: string;
  target: WorkTarget;
  parts: PlanPart[];
  // Why none of it changes now: the work ended, or its plan is still being made.
  closed: string | null;
}

export type PlanChange =
  | { kind: 'edit'; part: number; title?: string; body?: string; dependsOn?: number[]; covers?: string[] }
  // `at`: the number it takes; after the last one without it. `dependsOn`: always parts before it.
  | { kind: 'add'; at?: number; title: string; body: string; dependsOn: number[]; covers?: string[] }
  | { kind: 'remove'; part: number };

// As many as a plan may leave (tasks.set).
const MAX_PARTS = 30;

// A part about to start has no run yet while its checkout is made: how long it counts as started.
const STARTING_MS = 30 * 60_000;

const STARTED = 'ya empezó: no se cambia. El ajuste va en una parte nueva.';

const listed = (numbers: number[]) => (numbers.length === 1 ? `la parte ${numbers[0]}` : `las partes ${numbers.join(', ')}`);

// Why the plan doesn't take the change, for the person; null when it does.
export function refusedChange(plan: Pick<Plan, 'parts' | 'closed'>, change: PlanChange): string | null {
  if (plan.closed) return plan.closed;
  const { parts } = plan;

  if (change.kind === 'add') {
    const at = change.at ?? parts.length + 1;
    if (parts.length >= MAX_PARTS) return `El plan ya tiene ${MAX_PARTS} partes, el máximo.`;
    if (at < 1 || at > parts.length + 1) return `El plan tiene ${parts.length} partes: la nueva va de la 1 a la ${parts.length + 1}.`;
    const after = parts.filter((p) => p.position >= at && p.started).at(-1);
    if (after) return `La parte ${after.position} ya empezó y no cambia de número: la nueva va después, desde la ${after.position + 1}.`;

    return badDependency(change.dependsOn, at);
  }

  const part = parts.find((p) => p.position === change.part);
  if (!part) return `El plan no tiene una parte ${change.part}: tiene ${parts.length}.`;
  if (part.started) return `La parte ${part.position} ${STARTED}`;

  if (change.kind === 'remove') {
    if (parts.length === 1) return 'Es la única parte del plan: para no hacerla, se descarta el trabajo.';
    const needing = parts.filter((p) => p.dependsOn.includes(part.position)).map((p) => p.position);
    if (needing.length)
      return `De la parte ${part.position} ${needing.length === 1 ? 'depende' : 'dependen'} ${listed(needing)}: primero se cambia de qué depende.`;
    const after = parts.find((p) => p.position > part.position && p.started);

    return after ? `La parte ${after.position} ya empezó y no cambia de número: la ${part.position} no se puede quitar.` : null;
  }

  if (change.dependsOn && part.body === null && change.body === undefined)
    return `La parte ${part.position} no tiene detalle: para decir de qué depende, hace falta también su detalle.`;
  const next = edited(part, change);
  if (next.title === part.title && next.body === part.body && sameList(next.dependsOn, part.dependsOn) && sameList(next.covers, part.covers))
    return 'La parte ya está así.';

  return badDependency(next.dependsOn, part.position);
}

const badDependency = (dependsOn: number[], position: number) =>
  dependsOn.some((n) => n < 1 || n >= position) ? 'Una parte depende solo de las anteriores.' : null;

const sameList = <T>(a: T[], b: T[]) => a.length === b.length && a.every((n, i) => n === b[i]);

const inOrder = (numbers: number[]) => [...new Set(numbers)].sort((a, b) => a - b);

export function edited(part: PlanPart, change: Extract<PlanChange, { kind: 'edit' }>): Pick<PlanPart, 'title' | 'body' | 'dependsOn' | 'covers'> {
  return {
    title: change.title ?? part.title,
    body: change.body ?? part.body,
    dependsOn: change.dependsOn ? inOrder(change.dependsOn) : part.dependsOn,
    covers: change.covers ?? part.covers,
  };
}

// The plan as a card was asked on: with another one, the card's part may not be the same.
export function planMark(plan: Plan): string {
  const said = [plan.workId, ...plan.parts.map((p) => [p.id, p.title, p.body, p.dependsOn, p.covers])];

  return createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 40);
}

// A work's plan; null for one that goes by none (a direct issue).
export async function planOf(db: Querier, workId: string): Promise<Plan | null> {
  const work = await db
    .selectFrom('works')
    .innerJoin('external_refs as ref', (join) => join.onRef('ref.entity_id', '=', 'works.id').on('ref.entity_type', '=', 'work').on('ref.kind', '=', 'work'))
    .select(['works.state', 'works.options', 'ref.connection_id', 'ref.external_id'])
    .where('works.id', '=', workId)
    .executeTakeFirst();
  const options = (work?.options ?? {}) as { planned?: boolean; planPending?: string; partStarting?: { position: number; at: string } };
  if (!work || !options.planned) return null;

  const [tasks, live] = await Promise.all([
    db
      .selectFrom('tasks')
      .leftJoin('staged_changes as staged', 'staged.task_id', 'tasks.id')
      .select([
        'tasks.id',
        'tasks.position',
        'tasks.title',
        'tasks.body',
        'tasks.depends_on',
        'tasks.covers',
        'tasks.state',
        'tasks.change_id',
        'staged.task_id as staged',
      ])
      .where('tasks.work_id', '=', workId)
      .orderBy('tasks.position')
      .execute(),
    liveSlices(db, workId),
  ]);
  if (!tasks.length && !options.planPending) return null;
  const { partStarting } = options;
  const starting = partStarting && Date.now() - Date.parse(partStarting.at) < STARTING_MS ? partStarting.position : null;

  return {
    workId,
    target: { connectionId: work.connection_id, kind: 'work', id: work.external_id },
    parts: tasks.map((t) => ({
      id: String(t.id),
      position: t.position,
      title: t.title,
      body: t.body,
      dependsOn: t.depends_on,
      covers: t.covers,
      started: t.state !== 'pending' || t.change_id !== null || t.staged !== null || live.has(t.position - 1) || starting === t.position,
    })),
    closed: isClosedWork(work.state)
      ? 'El trabajo ya terminó: un ajuste va en un issue nuevo.'
      : options.planPending
        ? 'ronin todavía arma el plan: sus partes se cambian cuando termine.'
        : null,
  };
}

// Changes it, if it's still the plan the person saw. Refused, it says why.
export async function changePlan(model: ModelWrites, plan: Plan, change: PlanChange, by: string): Promise<void> {
  const mark = planMark(plan);

  await model.on(plan.target, 'el cambio en las partes', async (trx, work) => {
    // One at a time, and never while the tick starts a part (startPart).
    await trx.selectFrom('works').select('id').where('id', '=', work.id).forUpdate().execute();
    const now = await planOf(trx, work.id);
    if (!now || planMark(now) !== mark) throw new DomainError('El plan cambió desde que se propuso: no se hizo nada.', { status: 409 });
    const why = refusedChange(now, change);
    if (why) throw new DomainError(why, { status: 409 });

    const ctx: EventContext = { source: 'dashboard', onBehalfOf: await userOf(trx, by) };
    await apply(trx, ctx, work, now.parts, change);
    await settleProgress(trx, ctx, work.id);
  });
}

async function apply(trx: Querier, ctx: EventContext, work: WorkRef, parts: PlanPart[], change: PlanChange): Promise<void> {
  if (change.kind === 'edit') {
    const part = parts.find((p) => p.position === change.part)!;

    return update(trx, ctx, work, part, { ...edited(part, change), position: part.position });
  }

  if (change.kind === 'add') {
    const at = change.at ?? parts.length + 1;
    // The last one first: two never have the same number.
    for (const part of parts.filter((p) => p.position >= at).reverse())
      await update(trx, ctx, work, part, { ...part, position: part.position + 1, dependsOn: part.dependsOn.map((n) => (n >= at ? n + 1 : n)) });

    return createTask(trx, ctx, work, at, change.title, { body: change.body, dependsOn: inOrder(change.dependsOn), covers: change.covers });
  }

  const gone = parts.find((p) => p.position === change.part)!;
  await trx.deleteFrom('tasks').where('id', '=', gone.id).execute();
  await recordEvent(trx, ctx, { entity: { type: 'task', id: gone.id }, kind: 'task.removed', payload: { work: work.id, position: gone.position } });
  for (const part of parts.filter((p) => p.position > gone.position))
    await update(trx, ctx, work, part, {
      ...part,
      position: part.position - 1,
      dependsOn: part.dependsOn.map((n) => (n > gone.position ? n - 1 : n)),
    });
}

async function update(
  trx: Querier,
  ctx: EventContext,
  work: WorkRef,
  part: PlanPart,
  next: Pick<PlanPart, 'position' | 'title' | 'body' | 'dependsOn' | 'covers'>,
): Promise<void> {
  await trx
    .updateTable('tasks')
    .set({
      position: next.position,
      title: next.title,
      body: next.body,
      depends_on: JSON.stringify(next.dependsOn),
      covers: JSON.stringify(next.covers),
      updated_at: new Date().toISOString(),
    })
    .where('id', '=', part.id)
    .execute();
  await recordEvent(trx, ctx, { entity: { type: 'task', id: part.id }, kind: 'task.updated', payload: { work: work.id, position: next.position } });
}

// The tick is about to start a part, before its run is there to see: from
// here it doesn't change. False when the plan changed since it was read, and
// that number is another part's.
export async function startPart(db: Db, repo: string, target: WorkTarget, index: number, title: string): Promise<boolean> {
  const work = await lookupWork(db, repo, target);
  if (!work) return true;

  return db.transaction().execute(async (trx) => {
    await trx.selectFrom('works').select('id').where('id', '=', work.id).forUpdate().execute();
    const task = await trx
      .selectFrom('tasks')
      .select('title')
      .where('work_id', '=', work.id)
      .where('position', '=', index + 1)
      .executeTakeFirst();
    if (task?.title !== title) return false;

    await setStarting(trx, work.id, { position: index + 1, at: new Date().toISOString() });

    return true;
  });
}

// Its run ended, or never came to be: what it left says whether it started.
export async function partStopped(db: Db, repo: string, target: WorkTarget): Promise<void> {
  const work = await lookupWork(db, repo, target);
  if (work) await setStarting(db, work.id, null);
}

async function setStarting(db: Querier, workId: string, starting: { position: number; at: string } | null): Promise<void> {
  const options = starting ? sql<string>`options || ${JSON.stringify({ partStarting: starting })}::jsonb` : sql<string>`options - 'partStarting'`;
  await db.updateTable('works').set({ options }).where('id', '=', workId).execute();
}
