import { enqueueWrite } from '@domains/outbox/outbox.js';
import type { Querier } from '@domains/work/events.js';
import type { WorkReflection } from '@platform/integrations/contract/issues.js';
import { REFLECTED_BLOCK_REASONS } from './keys.js';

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
