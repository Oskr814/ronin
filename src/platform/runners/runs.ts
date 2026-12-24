import { sql } from 'kysely';
import type { Db } from '../db/db.js';
import { LOST_MS, type RemoteEvent, type RemoteLaunch, type RunEnd } from './protocol.js';

// The runs on a workspace's runners, in the database (#1340): the process
// that waits for one (remote.ts) and the API, which the machine calls
// (domains/runners/machine-routes.ts), meet here.

const ago = (now: Date, ms: number) => new Date(now.getTime() - ms);

// A run nobody waits for any more (its process died): out of the way, and
// its machine is told to stop it.
async function dropAbandoned(db: Db, now: Date): Promise<void> {
  await db.deleteFrom('runner_runs').where('waited_at', '<', ago(now, LOST_MS)).execute();
}

// To the connected runner of the repo's workspace with the most free slots;
// null when none has one. The rows stay locked meanwhile, so two runs can't
// take the same slot.
export async function assignRun(db: Db, launch: RemoteLaunch, now = new Date()): Promise<{ id: string; runner: string } | null> {
  await dropAbandoned(db, now);

  return db.transaction().execute(async (trx) => {
    const runners = await trx
      .selectFrom('runners')
      .innerJoin('projects', 'projects.workspace_id', 'runners.workspace_id')
      .select(['runners.id', 'runners.name', 'runners.slots'])
      .where('projects.repo', '=', launch.repo)
      .where('projects.archived_at', 'is', null)
      .where('runners.last_seen_at', '>', ago(now, LOST_MS))
      .where('runners.paused_at', 'is', null)
      .where('runners.machine_paused_at', 'is', null)
      .orderBy('runners.id')
      .forUpdate('runners')
      .execute();
    if (!runners.length) return null;

    const busy = await trx
      .selectFrom('runner_runs')
      .select(['runner_id', sql<number>`count(*)::int`.as('runs')])
      .groupBy('runner_id')
      .execute();
    const free = runners.map((r) => ({ ...r, free: r.slots - (busy.find((b) => b.runner_id === r.id)?.runs ?? 0) })).sort((a, b) => b.free - a.free)[0];
    if (free.free <= 0) return null;

    const row = await trx
      .insertInto('runner_runs')
      .values({ runner_id: free.id, run_id: launch.runId, launch: JSON.stringify(launch), waited_at: now.toISOString() })
      .returning('id')
      .executeTakeFirstOrThrow();

    return { id: row.id, runner: free.name };
  });
}

export interface RunNews {
  claimed: boolean;
  seenAt: Date | null;
  ended: RunEnd | null;
  events: Array<{ id: string; event: RemoteEvent }>;
}

// What's new of a run for who waits for it, saying it still waits. Null
// once the row is gone (its runner was removed).
export async function runNews(db: Db, id: string, after: string, cancel: boolean, now = new Date()): Promise<RunNews | null> {
  const at = now.toISOString();
  const row = await db
    .updateTable('runner_runs')
    .set({ waited_at: at, ...(cancel ? { cancelled_at: at } : {}) })
    .where('id', '=', id)
    .returning(['claimed_at', 'seen_at', 'ended'])
    .executeTakeFirst();
  if (!row) return null;

  // After the row: the end is written once every event is.
  const events = await db
    .selectFrom('runner_run_events')
    .select(['id', 'event'])
    .where('runner_run_id', '=', id)
    .where('id', '>', after)
    .orderBy('id')
    .execute();

  return { claimed: row.claimed_at !== null, seenAt: row.seen_at, ended: row.ended, events };
}

export async function dropRun(db: Db, id: string): Promise<void> {
  await db.deleteFrom('runner_runs').where('id', '=', id).execute();
}

// Only while its machine hasn't taken it.
export async function dropUnclaimed(db: Db, id: string): Promise<boolean> {
  const row = await db.deleteFrom('runner_runs').where('id', '=', id).where('claimed_at', 'is', null).returning('id').executeTakeFirst();

  return row !== undefined;
}

// The next run of a machine, once: only one of its own, and only while its
// repo is still in its workspace.
export async function claimRun(db: Db, runner: { id: string; workspaceId: string }, now = new Date()): Promise<{ id: string; launch: RemoteLaunch } | null> {
  const at = now.toISOString();
  const row = await db
    .updateTable('runner_runs')
    .set({ claimed_at: at, seen_at: at })
    .where('id', '=', (qb) =>
      qb
        .selectFrom('runner_runs')
        .select('runner_runs.id')
        .where('runner_id', '=', runner.id)
        .where('claimed_at', 'is', null)
        .where('waited_at', '>', ago(now, LOST_MS))
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom('projects')
              .select('projects.id')
              .where('projects.workspace_id', '=', runner.workspaceId)
              .where('projects.repo', '=', sql<string>`runner_runs.launch->>'repo'`)
              .where('projects.archived_at', 'is', null),
          ),
        )
        .orderBy('runner_runs.id')
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returning(['id', 'launch'])
    .executeTakeFirst();

  return row ?? null;
}

// What a machine says of its run. Null when it no longer has it.
export async function addEvents(db: Db, runnerId: string, id: string, events: RemoteEvent[], now = new Date()): Promise<{ cancel: boolean } | null> {
  const row = await touch(db, runnerId, id, now);
  if (!row) return null;

  if (events.length)
    await db
      .insertInto('runner_run_events')
      .values(events.map((event) => ({ runner_run_id: id, event: JSON.stringify(event) })))
      .execute();

  return { cancel: row.cancelled_at !== null };
}

export async function endRun(db: Db, runnerId: string, id: string, end: RunEnd, now = new Date()): Promise<boolean> {
  const row = await db
    .updateTable('runner_runs')
    .set({ ended: JSON.stringify(end), seen_at: now.toISOString() })
    .where('id', '=', id)
    .where('runner_id', '=', runnerId)
    .where('claimed_at', 'is not', null)
    .where('ended', 'is', null)
    .returning('id')
    .executeTakeFirst();

  return row !== undefined;
}

const touch = (db: Db, runnerId: string, id: string, now: Date) =>
  db
    .updateTable('runner_runs')
    .set({ seen_at: now.toISOString() })
    .where('id', '=', id)
    .where('runner_id', '=', runnerId)
    .where('claimed_at', 'is not', null)
    .where('ended', 'is', null)
    .where('waited_at', '>', ago(now, LOST_MS))
    .returning('cancelled_at')
    .executeTakeFirst();
