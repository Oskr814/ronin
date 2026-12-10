import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { SPEC_EVENT, type SpecSession } from './store.js';
import type { SpecPrototype, PrototypeStatus, PrototypeShot } from './types.js';

// The prototypes of a spec's conversation: since #931, HTML and CSS that an
// agent of the spec's process writes (prototyper.ts), each change a new
// version of the same one. The earlier ones (#801) were made on the app,
// with the portal's engine: they stay, with their images and their diff.

// What the dashboard reads of one: the HTML and the diff, each by its route.
export type SpecPrototypeView = Omit<SpecPrototype, 'patch' | 'told' | 'html'>;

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
  version: number;
  html: string | null;
};

function toPrototype(row: Row): SpecPrototype {
  return {
    n: row.n,
    version: row.version,
    html: row.html,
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

export const viewOf = ({ patch: _patch, told: _told, html: _html, ...view }: SpecPrototype): SpecPrototypeView => view;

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

export class PrototypeUnknown extends Error {
  constructor(readonly n: number) {
    super(`no hay un prototipo ${n} en HTML`);
  }
}

// A new one, or the next version of `of`, queued. One at a time per spec:
// while another is queued or running, PrototypeBusy.
export async function createPrototype(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  input: { instruction: string; requestedBy: string; of?: number },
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

    if (input.of !== undefined) {
      const again = await trx
        .updateTable('spec_prototypes')
        .set({ status: 'queued', instruction: input.instruction, requested_by: input.requestedBy, error: null, ended_at: null, told: false })
        .where('session_id', '=', session.id)
        .where('n', '=', input.of)
        .where('html', 'is not', null)
        .returningAll()
        .executeTakeFirst();
      if (!again) throw new PrototypeUnknown(input.of);

      return toPrototype(again as Row);
    }

    const row = await trx
      .insertInto('spec_prototypes')
      .values({
        session_id: session.id,
        n: (rows.at(-1)?.n ?? 0) + 1,
        from_n: null,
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

// A version of one, written: the next number, and its HTML.
export async function savePrototypeVersion(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  n: number,
  saved: { html: string; message: string | null },
): Promise<number> {
  const row = await db
    .updateTable('spec_prototypes')
    .set((eb) => ({
      version: eb('version', '+', 1),
      html: saved.html,
      message: saved.message,
      status: 'done',
      error: null,
      ended_at: new Date().toISOString(),
    }))
    .where('session_id', '=', session.id)
    .where('n', '=', n)
    .returning('version')
    .executeTakeFirstOrThrow();
  changed(db, session);

  return row.version;
}

// The ones queued or running, in order: a process that starts again takes them up.
export async function pendingPrototypes(db: Db, sessionId: string): Promise<SpecPrototype[]> {
  return (await listPrototypes(db, sessionId)).filter((p) => p.status === 'queued' || p.status === 'running');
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
