import { sql, type Kysely, type Selectable } from 'kysely';
import { openBlock as openModelBlock, resolveBlock } from '@domains/model/work/blocks.js';
import type { BlockedThing } from '@domains/model/work/types.js';
import { recordEvent } from '@domains/model/work/events.js';
import type { Db } from '@platform/db/db.js';
import type { ActorProfile, Database, OutboxTable } from '@platform/db/schema.js';
import type { Actor, ExternalRef, IdempotencyKey, IdentityRef, WriteAttempt } from '@platform/integrations/contract/common.js';
import { IntegrationError, isIntegrationError } from '@platform/integrations/contract/errors.js';
import { OPERATIONS, isOperation, signature } from './operations.js';
import { keepAssignment, placedOn } from './assignment.js';
import type { AssignOutcome, OperationName, OperationPayloads, Roles, WriteRole, UnblockAction, MadeChildren } from './types.js';

// The outbox (#501, docs/INTEGRATIONS.md §7): the core notes each write to
// an integration in the same transaction in which it changes its state
// (enqueueWrite), and the dispatcher sends it later (dispatchOutbox). A
// write that fails and may work later goes back with the same idempotency
// key and a growing wait; one that won't, or that hasn't gone out in a day,
// becomes a block on the work or change it concerns.
//
// Guarantees:
// - At least once, never twice in effect: a write can reach the integration
//   more than once (a dispatcher that died after sending, a lease that ran
//   out), and the integration's idempotency by key (§4) makes the repeats
//   write nothing.
// - The writes about one thing (connection, work or change) go out in the
//   order they were noted: one waits while an older one is unfinished, so a
//   retried title can't overwrite a newer one.
// - Every write that went out or failed leaves an event, with on whose
//   behalf and as which actor (§5, §9).

export interface Clock {
  now(): Date;
}

const systemClock: Clock = { now: () => new Date() };

type Querier = Kysely<Database>;

export interface Concerns {
  type: 'work' | 'change';
  id: string;
}

export interface WriteRequest<O extends OperationName> {
  connectionId: string;
  operation: O;
  payload: OperationPayloads[O];
  key: IdempotencyKey;
  // The user who asked for it, or the responsible when the core decided it
  // (§5). null: nobody (a nightly pass).
  onBehalfOf: string | null;
  // The profile it goes out as; by default, the connection's.
  actingAs?: ActorProfile;
  // The work or change it's about: where it becomes a block if it can't go out.
  concerns: Concerns | null;
}

// Notes a write, inside the caller's transaction. The same key again is a
// no-op: created false, and the write noted first stands.
export async function enqueueWrite<O extends OperationName>(
  trx: Querier,
  write: WriteRequest<O>,
  clock: Clock = systemClock,
): Promise<{ id: string | null; created: boolean }> {
  const actingAs = write.actingAs ?? (await connectionProfile(trx, write.connectionId));
  const now = clock.now().toISOString();
  const row = await trx
    .insertInto('outbox')
    .values({
      connection_id: write.connectionId,
      operation: write.operation,
      payload: JSON.stringify(write.payload),
      idempotency_key: write.key,
      on_behalf_of_user_id: write.onBehalfOf,
      acting_as: actingAs,
      entity_type: write.concerns?.type ?? null,
      entity_id: write.concerns?.id ?? null,
      created_at: now,
      next_attempt_at: now,
    })
    .onConflict((oc) => oc.column('idempotency_key').doNothing())
    .returning('id')
    .executeTakeFirst();

  return { id: row?.id ?? null, created: row !== undefined };
}

async function connectionProfile(trx: Querier, connectionId: string): Promise<ActorProfile> {
  const conn = await trx.selectFrom('connections').select('actor_profile').where('id', '=', connectionId).executeTakeFirst();
  if (!conn?.actor_profile) throw new Error(`la conexión ${connectionId} no tiene perfil de actor: hay que decir con cuál sale la escritura`);

  return conn.actor_profile;
}

// connectionId → that connection's integration, for the role an operation
// runs on. A connection that can't be resolved throws an IntegrationError
// (not_found, unauthorized…), handled like any failure of the write.
export interface IntegrationRegistry {
  resolve<R extends WriteRole>(connectionId: string, role: R): Promise<Roles[R]>;
}

export interface DispatchOptions {
  registry: IntegrationRegistry;
  clock?: Clock;
  // Rows claimed at a time.
  batch?: number;
  // At most this many rows per call, so a job's pass ends.
  max?: number;
  // Only the writes about this entity (a work a merge just finished, sent
  // right then instead of on the scheduler's next pass).
  concerns?: { type: 'work' | 'change'; id: string };
  // How long a claimed row is this dispatcher's: after it, a row still in
  // `sending` (its dispatcher died) is due again.
  leaseMs?: number;
}

export interface DispatchSummary {
  sent: number;
  retried: number;
  failed: number;
  expired: number;
  // Finished by another dispatcher after this one's lease ran out.
  lost: number;
}

export const LEASE_MS = 5 * 60_000;
// §7: a write that hasn't gone out in a day becomes a block.
export const EXPIRE_MS = 24 * 60 * 60_000;
export const BACKOFF_BASE_MS = 60_000;
export const BACKOFF_MAX_MS = 60 * 60_000;

export const BLOCK_WRITE_FAILED = 'write_failed';
export const BLOCK_WRITE_EXPIRED = 'write_expired';

type OutboxRow = Selectable<OutboxTable>;

// What needs to know the assignee ronin put before (assignment.ts).
const RESPONSIBLE = new Set<OperationName>(['issues.assignResponsible', 'issues.releaseResponsible']);

// The single entry point a job calls (§7): sends the due writes, batch by
// batch, until none is due or `max` were handled.
export async function dispatchOutbox(db: Db, opts: DispatchOptions): Promise<DispatchSummary> {
  const summary: DispatchSummary = { sent: 0, retried: 0, failed: 0, expired: 0, lost: 0 };
  const batch = opts.batch ?? 20;
  const max = opts.max ?? 500;
  let handled = 0;

  while (handled < max) {
    const rows = await claimDue(db, Math.min(batch, max - handled), opts);
    if (rows.length === 0) break;

    for (const row of rows) {
      summary[await dispatchRow(db, row, opts)] += 1;
    }

    handled += rows.length;
  }

  return summary;
}

// Takes the due rows for this dispatcher: pending ones whose time came, and
// sending ones whose lease ran out. `skip locked` leaves the rows another
// dispatcher is claiming right now to it, and a row with an older
// unfinished write about the same thing waits for it. So does one behind an
// older write that failed while its block is open: a person says whether
// it goes again or not (unblockWrites), and the newer go after. Each claim counts as
// an attempt, and the attempt number is the claim's token: a dispatcher
// whose lease ran out can't finish a row another one took since.
async function claimDue(db: Db, limit: number, opts: DispatchOptions): Promise<OutboxRow[]> {
  const now = (opts.clock ?? systemClock).now();
  const leaseUntil = new Date(now.getTime() + (opts.leaseMs ?? LEASE_MS));
  const { rows } = await sql<OutboxRow>`
    update outbox set state = 'sending', attempts = attempts + 1, next_attempt_at = ${leaseUntil}
    where id in (
      select o.id from outbox o
      where o.state in ('pending', 'sending') and o.next_attempt_at <= ${now}
        and (${opts.concerns?.type ?? null}::text is null or (o.entity_type = ${opts.concerns?.type ?? null} and o.entity_id = ${opts.concerns?.id ?? null}))
        and not exists (
          select 1 from outbox older
          where older.state in ('pending', 'sending')
            and older.connection_id = o.connection_id
            and older.entity_type = o.entity_type
            and older.entity_id = o.entity_id
            and older.id < o.id
        )
        and not exists (
          select 1 from outbox older
          join blocks b on b.entity_type = older.entity_type and b.entity_id = older.entity_id
            and b.reason in (${BLOCK_WRITE_FAILED}, ${BLOCK_WRITE_EXPIRED}) and b.resolved_at is null
          where older.state = 'failed'
            and older.connection_id = o.connection_id
            and older.entity_type = o.entity_type
            and older.entity_id = o.entity_id
            and older.id < o.id
        )
      order by o.next_attempt_at, o.id
      limit ${limit}
      for update skip locked
    )
    returning *`.execute(db);

  return rows.sort((a, b) => Number(a.id) - Number(b.id));
}

// Whether any write is due now: what the scheduler asks before queuing a
// dispatch (apps/api/jobs/scheduler.ts).
export async function hasDueWrites(db: Querier, now = new Date()): Promise<boolean> {
  const row = await db
    .selectFrom('outbox')
    .select('id')
    .where('state', 'in', ['pending', 'sending'])
    .where('next_attempt_at', '<=', now)
    .limit(1)
    .executeTakeFirst();

  return row !== undefined;
}

// A person unblocks the writes about a thing that failed or expired: with
// 'retry' its rows go back to pending, due now; with 'discard' they stay
// failed and won't go. Either way the block resolves, with who did and an
// event per row (write.retried or write.discarded), and the writes that
// waited behind them go next. The day of §7 counts again from now for
// all of them, so the ones that waited don't expire as soon as they're
// claimed. Returns the rows it handled; null without that open block.
export async function unblockWrites(
  trx: Querier,
  on: BlockedThing,
  reason: typeof BLOCK_WRITE_FAILED | typeof BLOCK_WRITE_EXPIRED,
  action: UnblockAction,
  opts: { by: string | null; clock?: Clock },
): Promise<string[] | null> {
  const now = (opts.clock ?? systemClock).now();
  const block = await trx
    .selectFrom('blocks')
    .select('unblock')
    .where('entity_type', '=', on.type)
    .where('entity_id', '=', on.id)
    .where('reason', '=', reason)
    .where('resolved_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!block) return null;

  const listed = ((block.unblock.outbox ?? []) as Array<{ id: string }>).map((r) => r.id);
  const rows = listed.length ? await trx.selectFrom('outbox').selectAll().where('id', 'in', listed).where('state', '=', 'failed').orderBy('id').execute() : [];

  for (const row of rows) {
    if (action === 'retry') {
      await sql`update outbox set state = 'pending', next_attempt_at = ${now}, created_at = ${now} where id = ${row.id}`.execute(trx);
    }

    await writeEvent(trx, row, now, action === 'retry' ? 'write.retried' : 'write.discarded', { by: opts.by }, row.acting_as, null);
  }

  await sql`update outbox set created_at = ${now}
    where state = 'pending' and entity_type = ${on.type} and entity_id = ${on.id}`.execute(trx);
  await resolveBlock(trx, { source: 'outbox', at: now, onBehalfOf: opts.by }, on, reason, { by: opts.by, payload: { action, outbox: rows.map((r) => r.id) } });

  return rows.map((r) => r.id);
}

type Outcome = 'sent' | 'retried' | 'failed' | 'expired' | 'lost';

async function dispatchRow(db: Db, row: OutboxRow, opts: DispatchOptions): Promise<Outcome> {
  const clock = opts.clock ?? systemClock;
  const now = clock.now();

  if (now.getTime() - row.created_at.getTime() >= EXPIRE_MS) {
    const why = row.last_error ? `no salió en un día; el último error: ${row.last_error}` : 'no salió en un día';

    return fail(db, row, now, BLOCK_WRITE_EXPIRED, 'expired', why);
  }

  if (!isOperation(row.operation)) return fail(db, row, now, BLOCK_WRITE_FAILED, 'invalid', `operación desconocida: ${row.operation}`);

  try {
    const sent = await send(db, row, row.operation, opts.registry);

    return await succeed(db, row, clock.now(), sent);
  } catch (e) {
    const error = isIntegrationError(e) ? e : new IntegrationError('transient', e instanceof Error ? e.message : String(e), { cause: e });
    const at = clock.now();
    if (error.retryable) return retry(db, row, at, error);

    return fail(db, row, at, BLOCK_WRITE_FAILED, error.code, error.message);
  }
}

interface Sent {
  ref: ExternalRef | null;
  children: MadeChildren['children'];
  assigned?: AssignOutcome;
  actor: Actor;
}

async function send(db: Db, row: OutboxRow, operation: OperationName, registry: IntegrationRegistry): Promise<Sent> {
  const op = OPERATIONS[operation] as unknown as {
    role: WriteRole;
    sign?: (payload: unknown, footer: string) => unknown;
    run: (
      integration: unknown,
      payload: unknown,
      key: string,
      attempt: WriteAttempt,
    ) => Promise<ExternalRef | MadeChildren | { assigned: AssignOutcome } | void>;
  };
  const integration = await registry.resolve(row.connection_id, op.role);
  let payload = op.sign && !integration.actor.distinctActor ? op.sign(row.payload, signature(await requester(db, row))) : row.payload;
  if (RESPONSIBLE.has(operation) && !row.payload.part) payload = { ...row.payload, ours: await placedOn(db, row.entity_id) };

  // Each claim counts as an attempt (claimDue): the first one is the only
  // one that can't have written anything before.
  const made = await op.run(integration, payload, row.idempotency_key, { firstTry: row.attempts === 1 });
  if (made && 'children' in made) return { ref: null, children: made.children, actor: integration.actor };
  if (made && 'assigned' in made) return { ref: null, children: [], assigned: made.assigned, actor: integration.actor };

  return { ref: made ?? null, children: [], actor: integration.actor };
}

// On whose behalf a write goes, as that person's account in the
// connection's integration (identity_accounts, by its site), or their name.
async function requester(db: Db, row: OutboxRow): Promise<{ login: string | null; name: string } | null> {
  if (!row.on_behalf_of_user_id) return null;

  const conn = await db.selectFrom('connections').select(['integration', 'config']).where('id', '=', row.connection_id).executeTakeFirstOrThrow();
  const site = typeof conn.config.site === 'string' ? conn.config.site : '';
  const person = await db
    .selectFrom('users')
    .leftJoin('identity_accounts', (join) =>
      join
        .onRef('identity_accounts.user_id', '=', 'users.id')
        .on('identity_accounts.integration', '=', conn.integration)
        .on('identity_accounts.site', '=', site),
    )
    .select(['users.name', 'identity_accounts.login'])
    .where('users.id', '=', row.on_behalf_of_user_id)
    .executeTakeFirst();
  if (!person) return null;

  return { login: person.login, name: person.name };
}

async function succeed(db: Db, row: OutboxRow, now: Date, { ref, children, assigned, actor }: Sent): Promise<Outcome> {
  return db.transaction().execute(async (trx) => {
    const done = await trx
      .updateTable('outbox')
      .set({ state: 'done', done_at: now, last_error: null })
      .where('id', '=', row.id)
      .where('state', '=', 'sending')
      .where('attempts', '=', row.attempts)
      .executeTakeFirst();
    if (done.numUpdatedRows === 0n) return 'lost';

    await writeEvent(
      trx,
      row,
      now,
      'write.sent',
      { ...(ref ? { ref } : {}), ...(assigned ? { assigned: assigned.state } : {}) },
      actor.profile,
      `outbox:${row.idempotency_key}`,
    );

    if (assigned && row.entity_id) await keepAssignment(trx, row.entity_id, (row.payload.who as IdentityRef | null | undefined) ?? null, assigned);
    if (ref && row.entity_type && row.entity_id) {
      await trx
        .insertInto('external_refs')
        .values({
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          connection_id: row.connection_id,
          kind: ref.kind,
          external_id: ref.id,
          url: ref.url ?? null,
        })
        .onConflict((oc) => oc.columns(['connection_id', 'kind', 'external_id']).doNothing())
        .execute();
    }
    // Each child work by its task (#1002): its key too, the one its page opens by.
    for (const child of children) {
      await trx
        .insertInto('external_refs')
        .values({
          entity_type: 'task',
          entity_id: child.task,
          connection_id: child.ref.connectionId,
          kind: child.ref.kind,
          external_id: child.ref.id,
          url: child.ref.url ?? null,
          key: child.key,
        })
        .onConflict((oc) => oc.columns(['connection_id', 'kind', 'external_id']).doUpdateSet({ url: child.ref.url ?? null, key: child.key }))
        .execute();
    }

    return 'sent';
  });
}

// Back to pending with the same key, after a wait that doubles with each
// attempt (1 min, 2, 4… up to an hour), or until the integration said it
// works again, if later. Never past the day's deadline: then it expires.
async function retry(db: Db, row: OutboxRow, now: Date, error: IntegrationError): Promise<Outcome> {
  const next = new Date(Math.min(Math.max(now.getTime() + backoffMs(row.attempts), error.resetAt?.getTime() ?? 0), row.created_at.getTime() + EXPIRE_MS));
  const updated = await db
    .updateTable('outbox')
    .set({ state: 'pending', next_attempt_at: next.toISOString(), last_error: `${error.code}: ${error.message}` })
    .where('id', '=', row.id)
    .where('state', '=', 'sending')
    .where('attempts', '=', row.attempts)
    .executeTakeFirst();

  return updated.numUpdatedRows === 0n ? 'lost' : 'retried';
}

export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(attempts - 1, 0), BACKOFF_MAX_MS);
}

async function fail(db: Db, row: OutboxRow, now: Date, reason: string, code: string, message: string): Promise<Outcome> {
  return db.transaction().execute(async (trx) => {
    const failed = await trx
      .updateTable('outbox')
      .set({ state: 'failed', last_error: `${code}: ${message}` })
      .where('id', '=', row.id)
      .where('state', '=', 'sending')
      .where('attempts', '=', row.attempts)
      .executeTakeFirst();
    if (failed.numUpdatedRows === 0n) return 'lost';

    const kind = reason === BLOCK_WRITE_EXPIRED ? 'write.expired' : 'write.failed';
    await writeEvent(trx, row, now, kind, { code, error: message }, row.acting_as, `outbox:${row.idempotency_key}:failed`);
    if (row.entity_type && row.entity_id) await openBlock(trx, row, now, reason, code, message);

    return reason === BLOCK_WRITE_EXPIRED ? 'expired' : 'failed';
  });
}

// One open block per thing and reason (blocks_open): a second write that
// fails on the same work joins the block that's there, with its detail,
// and adds its row to the block's `unblock.outbox`.
async function openBlock(trx: Querier, row: OutboxRow, now: Date, reason: string, code: string, message: string): Promise<void> {
  await openModelBlock(trx, eventContext(row, now, row.acting_as), {
    on: { type: row.entity_type as 'work' | 'change', id: row.entity_id! },
    reason,
    detail: `${row.operation}: ${message}`,
    unblock: { outbox: [{ id: row.id, operation: row.operation, code }] },
    append: 'outbox',
    payload: eventPayload(row, row.acting_as),
  });
}

function eventContext(row: OutboxRow, now: Date, actingAs: ActorProfile) {
  return { source: 'outbox', at: now, connectionId: row.connection_id, onBehalfOf: row.on_behalf_of_user_id, actingAs };
}

function eventPayload(row: OutboxRow, actingAs: ActorProfile): Record<string, unknown> {
  return {
    operation: row.operation,
    key: row.idempotency_key,
    outbox: row.id,
    attempts: row.attempts,
    ...(actingAs !== row.acting_as ? { enqueuedAs: row.acting_as } : {}),
  };
}

async function writeEvent(
  trx: Querier,
  row: OutboxRow,
  now: Date,
  kind: string,
  extra: Record<string, unknown>,
  actingAs: ActorProfile,
  dedupeKey: string | null,
): Promise<void> {
  const entity = row.entity_type && row.entity_id ? { type: row.entity_type, id: row.entity_id } : null;

  await recordEvent(trx, eventContext(row, now, actingAs), { entity, kind, payload: { ...eventPayload(row, actingAs), ...extra }, dedupeKey });
}
