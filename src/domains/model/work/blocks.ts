import { sql } from 'kysely';
import { recordEvent } from './events.js';
import type { EventContext, Querier, BlockedThing } from './types.js';

// The blocks of the own model (§3): why a work or a change waits on a
// person, and what unblocks it. Blocked isn't a state: a thing is blocked
// while it has an open block, and it stays in the state it was. One open
// block per thing and reason (blocks_open), so a second cause of the same
// kind joins the one that's there.
//
// Whoever opens a block says its reason: the import's (`labeled`,
// `missing_responsible`), the outbox's (`write_failed`, `write_expired`),
// the core's. A block whose `unblock.resolveAt` says when resolves itself
// then (resolveDueBlocks): a quota that comes back.

export interface OpenBlock {
  on: BlockedThing;
  reason: string;
  // Why ronin blocked (#839), for Métricas: the cause notifyBlocker got.
  cause?: string | null;
  detail: string | null;
  unblock: Record<string, unknown>;
  // A list in `unblock` that a block already open adds to instead of
  // replacing (the outbox's failed rows); the rest of `unblock` replaces it.
  append?: string;
  // More for the event, besides the block and its reason.
  payload?: Record<string, unknown>;
}

// Opens the block, or brings the open one of that reason up to date. Its
// event says which: block.opened or block.updated.
export async function openBlock(trx: Querier, ctx: EventContext, block: OpenBlock): Promise<{ id: string; created: boolean }> {
  const at = ctx.at ?? new Date();
  const unblock = JSON.stringify(block.unblock);
  const merged = block.append
    ? sql`excluded.unblock || jsonb_build_object(${block.append}::text, coalesce(blocks.unblock->${block.append}, '[]'::jsonb) || coalesce(excluded.unblock->${block.append}, '[]'::jsonb))`
    : sql`excluded.unblock`;
  const result = await sql<{ id: string; created: boolean }>`
    insert into blocks (entity_type, entity_id, reason, cause, detail, unblock, created_at)
    values (${block.on.type}, ${block.on.id}, ${block.reason}, ${block.cause ?? null}, ${block.detail}, ${unblock}::jsonb, ${at})
    on conflict (entity_type, entity_id, reason) where resolved_at is null
    do update set cause = coalesce(excluded.cause, blocks.cause), detail = excluded.detail, unblock = ${merged}
    returning id, (xmax = 0) as created`.execute(trx);
  const { id, created } = result.rows[0]!;

  await recordEvent(trx, ctx, {
    entity: block.on,
    kind: created ? 'block.opened' : 'block.updated',
    payload: { ...block.payload, block: id, reason: block.reason },
  });

  return { id, created };
}

// Resolves the open block of that reason, if there is one; `by` is the
// person who did. Returns its id, or null when nothing was open.
export async function resolveBlock(
  trx: Querier,
  ctx: EventContext,
  on: BlockedThing,
  reason: string,
  opts: { by?: string | null; payload?: Record<string, unknown> } = {},
): Promise<string | null> {
  const resolved = await trx
    .updateTable('blocks')
    .set({ resolved_at: ctx.at ?? new Date(), resolved_by_user_id: opts.by ?? null })
    .where('entity_type', '=', on.type)
    .where('entity_id', '=', on.id)
    .where('reason', '=', reason)
    .where('resolved_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (!resolved) return null;

  await recordEvent(trx, ctx, { entity: on, kind: 'block.resolved', payload: { ...opts.payload, block: resolved.id, reason } });

  return resolved.id;
}

export interface OpenBlockRow {
  id: string;
  reason: string;
  detail: string | null;
  unblock: Record<string, unknown>;
  createdAt: Date;
}

// The open blocks of a thing, oldest first.
export async function openBlocksOf(trx: Querier, on: BlockedThing): Promise<OpenBlockRow[]> {
  const rows = await trx
    .selectFrom('blocks')
    .select(['id', 'reason', 'detail', 'unblock', 'created_at'])
    .where('entity_type', '=', on.type)
    .where('entity_id', '=', on.id)
    .where('resolved_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .execute();

  return rows.map((r) => ({ id: r.id, reason: r.reason, detail: r.detail, unblock: r.unblock, createdAt: r.created_at }));
}

// The blocks whose `unblock.resolveAt` has come resolve themselves, nobody's doing:
// a quota that's back. Returns how many.
export async function resolveDueBlocks(trx: Querier, ctx: EventContext): Promise<number> {
  const at = ctx.at ?? new Date();
  const due = await trx
    .updateTable('blocks')
    .set({ resolved_at: at })
    .where('resolved_at', 'is', null)
    .where(sql<boolean>`(unblock->>'resolveAt') is not null and (unblock->>'resolveAt')::timestamptz <= ${at}`)
    .returning(['id', 'entity_type', 'entity_id', 'reason'])
    .execute();

  for (const b of due) {
    await recordEvent(trx, ctx, {
      entity: { type: b.entity_type, id: b.entity_id },
      kind: 'block.resolved',
      payload: { block: b.id, reason: b.reason, due: true },
    });
  }

  return due.length;
}
