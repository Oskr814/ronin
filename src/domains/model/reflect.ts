import { enqueueWrite } from '@domains/outbox/outbox.js';
import type { Querier } from '@domains/work/events.js';
import type { TaskView, WorkReflection } from '@platform/integrations/contract/issues.js';
import { BLOCK_CLOSED_OUTSIDE, REFLECTED_BLOCK_REASONS } from './keys.js';

// What the tracker shows of a work comes from the model (#501, §8 step 3;
// in every installation since plan B's B2c): its state, and whether it has
// an open block a person acts on (REFLECTED_BLOCK_REASONS: today's
// ronin:blocked, not the quota's, nor the import's work without a
// responsible, which GitHub never showed). The model's writes (writes.ts)
// call this in the transaction of each write, and the outbox sends it
// (issues.reflectState); the tracker writes only the difference.

export interface ReflectedWork {
  id: string;
  // The connection of its issue, and the issue's id there (owner/repo#N).
  connectionId: string;
  externalId: string;
}

// Queues the work's reflection, unless it's the one queued last: a write
// that didn't move its state or its block queues nothing. Returns whether
// it queued one.
export async function reflectWork(trx: Querier, work: ReflectedWork): Promise<boolean> {
  // Closed outside, the tracker already shows it closed: what ronin writes
  // of it meanwhile (a run still going) would open it again.
  const closedOutside = await trx
    .selectFrom('blocks')
    .select('id')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('reason', '=', BLOCK_CLOSED_OUTSIDE)
    .where('resolved_at', 'is', null)
    .executeTakeFirst();
  if (closedOutside) return false;

  const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
  const block = await trx
    .selectFrom('blocks')
    .select('id')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('reason', 'in', REFLECTED_BLOCK_REASONS)
    .where('resolved_at', 'is', null)
    .executeTakeFirst();
  const reflection: WorkReflection = { state, blocked: block !== undefined };

  const last = await trx
    .selectFrom('outbox')
    .select(['id', 'payload'])
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('operation', '=', 'issues.reflectState')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const lastReflection = (last?.payload as { reflection?: WorkReflection } | undefined)?.reflection;
  if (lastReflection && lastReflection.state === reflection.state && lastReflection.blocked === reflection.blocked) return false;

  // After the last one: two passes that reflect the same at once queue it once.
  const { created } = await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.reflectState',
    payload: { ref: { connectionId: work.connectionId, kind: 'work', id: work.externalId }, reflection },
    key: `reflect:${work.id}:after-${last?.id ?? 0}`,
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });

  return created;
}

// Queues the tasks the tracker shows (B3: the model has them, and GitHub
// Issues shows them as its checklist), unless they're the ones queued last.
// Only for a work whose tracker shows tasks: the outbox fails the operation
// on one that doesn't. Returns whether it queued them.
export async function reflectWorkTasks(trx: Querier, work: ReflectedWork): Promise<boolean> {
  const rows = await trx
    .selectFrom('tasks')
    .leftJoin('external_refs as ref', (join) =>
      join.onRef('ref.entity_id', '=', 'tasks.change_id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
    )
    .select(['tasks.position', 'tasks.title', 'tasks.state', 'ref.external_id'])
    .where('tasks.work_id', '=', work.id)
    .orderBy('tasks.position')
    .execute();
  const tasks: TaskView[] = rows.map((r) => ({ position: r.position, title: r.title, state: r.state, change: r.external_id ?? null }));

  const last = await trx
    .selectFrom('outbox')
    .select(['id', 'payload'])
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('operation', '=', 'issues.reflectTasks')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const lastTasks = (last?.payload as { tasks?: TaskView[] } | undefined)?.tasks ?? [];
  // Field by field: the payload comes back from jsonb with its keys in another order.
  const same = (a: TaskView[], b: TaskView[]) => JSON.stringify(a.map(fieldsOf)) === JSON.stringify(b.map(fieldsOf));
  if (same(lastTasks, tasks)) return false;

  const { created } = await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.reflectTasks',
    payload: { ref: { connectionId: work.connectionId, kind: 'work', id: work.externalId }, tasks },
    key: `tasks:${work.id}:after-${last?.id ?? 0}`,
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });

  return created;
}

function fieldsOf(t: TaskView): unknown[] {
  return [t.position, t.title, t.state, t.change ?? null];
}
