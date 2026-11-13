import type { Kysely } from 'kysely';
import type { ActorProfile, Database } from '@platform/db/schema.js';

// The events of the own model (§7): what happened, where it came from, on
// whose behalf and as which actor. Every move of the core, every block and
// every write of the outbox leaves one.

export type Querier = Kysely<Database>;

// Who's behind a change of the model: what wrote it (the core's planner,
// the dashboard, the outbox, the import), on whose behalf, as which
// profile, and when.
export interface EventContext {
  source: string;
  at?: Date;
  connectionId?: string | null;
  onBehalfOf?: string | null;
  actingAs?: ActorProfile | null;
}

export interface EventEntity {
  type: string;
  id: string;
}

export interface EventInput {
  entity: EventEntity | null;
  kind: string;
  payload: Record<string, unknown>;
  // Writing the same key again does nothing: the first stands.
  dedupeKey?: string | null;
}

export async function recordEvent(trx: Querier, ctx: EventContext, event: EventInput): Promise<void> {
  const insert = trx.insertInto('events').values({
    ...(ctx.at ? { at: ctx.at.toISOString() } : {}),
    source: ctx.source,
    connection_id: ctx.connectionId ?? null,
    entity_type: event.entity?.type ?? null,
    entity_id: event.entity?.id ?? null,
    kind: event.kind,
    payload: JSON.stringify(event.payload),
    on_behalf_of_user_id: ctx.onBehalfOf ?? null,
    acting_as: ctx.actingAs ?? null,
    dedupe_key: event.dedupeKey ?? null,
  });

  await (event.dedupeKey ? insert.onConflict((oc) => oc.column('dedupe_key').doNothing()) : insert).execute();
}
