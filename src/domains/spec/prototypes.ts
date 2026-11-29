import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { SPEC_EVENT, type SpecSession } from './store.js';

// The prototypes of a spec's conversation (#801): asked for in the
// conversation, each made by a worker of its own (prototype-worker.ts) with
// the portal's engine. An adjustment starts from the diff of the one before.

export type PrototypeStatus = 'queued' | 'running' | 'done' | 'failed';

export interface PrototypeShot {
  kind: 'antes' | 'despues';
  url: string;
  note?: string;
  viewport: 'desktop' | 'mobile';
}

export interface SpecPrototype {
  n: number;
  fromN: number | null;
  instruction: string;
  requestedBy: string;
  status: PrototypeStatus;
  // For whoever asked, and for the team.
  message: string | null;
  summary: string | null;
  shots: PrototypeShot[];
  patch: string | null;
  patchUrl: string | null;
  error: string | null;
  told: boolean;
  createdAt: string;
  endedAt: string | null;
}

// What the dashboard reads of one: the diff is read from where it was published.
export type SpecPrototypeView = Omit<SpecPrototype, 'patch' | 'told'>;

// The worker that makes one, by its name for launchWorker.
export const PROTOTYPE_WORKER = 'domains/spec/prototype-worker';

type Row = {
  n: number;
  from_n: number | null;
  instruction: string;
  requested_by: string;
  status: string;
  message: string | null;
  summary: string | null;
  shots: unknown;
  patch: string | null;
  patch_url: string | null;
  error: string | null;
  told: boolean;
  created_at: Date;
  ended_at: Date | null;
};

function toPrototype(row: Row): SpecPrototype {
  return {
    n: row.n,
    fromN: row.from_n,
    instruction: row.instruction,
    requestedBy: row.requested_by,
    status: row.status as PrototypeStatus,
    message: row.message,
    summary: row.summary,
    shots: (row.shots ?? []) as PrototypeShot[],
    patch: row.patch,
    patchUrl: row.patch_url,
    error: row.error,
    told: row.told,
    createdAt: row.created_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

export const viewOf = ({ patch: _patch, told: _told, ...view }: SpecPrototype): SpecPrototypeView => view;

const changed = (db: Db, session: Pick<SpecSession, 'id' | 'repo' | 'issue'>) =>
  publishQuietly(db, { type: SPEC_EVENT, repo: session.repo, issue: session.issue, session: session.id });

export async function listPrototypes(db: Db, sessionId: string): Promise<SpecPrototype[]> {
  const rows = await db.selectFrom('spec_prototypes').selectAll().where('session_id', '=', sessionId).orderBy('n').execute();

  return rows.map((r) => toPrototype(r as Row));
}

export async function getPrototype(db: Db, sessionId: string, n: number): Promise<SpecPrototype | null> {
  const row = await db.selectFrom('spec_prototypes').selectAll().where('session_id', '=', sessionId).where('n', '=', n).executeTakeFirst();

  return row ? toPrototype(row as Row) : null;
}

export class PrototypeBusy extends Error {
  constructor(readonly n: number) {
    super(`el prototipo ${n} todavía se está armando`);
  }
}

// A prototype queued or running for longer than this lost its worker (the
// runner went): it no longer holds the spec's turn.
export const STALE_MS = 3 * 60 * 60_000;

// A new one, adjusting the last that came out, if any. One at a time per
// spec: while another is queued or running, PrototypeBusy.
export async function createPrototype(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  input: { instruction: string; requestedBy: string },
): Promise<SpecPrototype> {
  const made = await db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom('spec_prototypes')
      .select(['n', 'status', 'created_at'])
      .where('session_id', '=', session.id)
      .orderBy('n')
      .forUpdate()
      .execute();
    for (const r of rows.filter((r) => (r.status === 'queued' || r.status === 'running') && Date.now() - r.created_at.getTime() > STALE_MS)) {
      await trx
        .updateTable('spec_prototypes')
        .set({ status: 'failed', error: 'se cortó porque ronin se reinició', ended_at: new Date().toISOString() })
        .where('session_id', '=', session.id)
        .where('n', '=', r.n)
        .execute();
      r.status = 'failed';
    }
    const going = rows.find((r) => r.status === 'queued' || r.status === 'running');
    if (going) throw new PrototypeBusy(going.n);

    const from = rows.filter((r) => r.status === 'done').at(-1)?.n ?? null;
    const row = await trx
      .insertInto('spec_prototypes')
      .values({
        session_id: session.id,
        n: (rows.at(-1)?.n ?? 0) + 1,
        from_n: from,
        instruction: input.instruction,
        requested_by: input.requestedBy,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return toPrototype(row as Row);
  });
  changed(db, session);

  return made;
}

export async function updatePrototype(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  n: number,
  patch: Partial<Pick<SpecPrototype, 'status' | 'message' | 'summary' | 'shots' | 'patch' | 'patchUrl' | 'error'>>,
): Promise<void> {
  const ending = patch.status === 'done' || patch.status === 'failed';
  await db
    .updateTable('spec_prototypes')
    .set({
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.message !== undefined ? { message: patch.message } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.shots !== undefined ? { shots: JSON.stringify(patch.shots) } : {}),
      ...(patch.patch !== undefined ? { patch: patch.patch } : {}),
      ...(patch.patchUrl !== undefined ? { patch_url: patch.patchUrl } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(ending ? { ended_at: new Date().toISOString() } : {}),
    })
    .where('session_id', '=', session.id)
    .where('n', '=', n)
    .execute();
  changed(db, session);
}

// The ones that ended and the spec's agent hasn't heard of, marked heard.
export async function takeUntold(db: Db, sessionId: string): Promise<SpecPrototype[]> {
  const rows = await db
    .updateTable('spec_prototypes')
    .set({ told: true })
    .where('session_id', '=', sessionId)
    .where('told', '=', false)
    .where('status', 'in', ['done', 'failed'])
    .returningAll()
    .execute();

  return rows.map((r) => toPrototype(r as Row)).sort((a, b) => a.n - b.n);
}
