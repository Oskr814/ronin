import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { kindOf } from '../findings/types.js';
import type { Presentation, PresentationRow, PresentationStatus, PresentationSource } from './types.js';

// A PR's presentation (#479), one per head it was made at: asked from
// Archivos, made by the PR's companion (#898, part 3), read by every screen
// on the PR. A new head doesn't touch the one before: the tablero shows it
// as of an earlier version until someone presents again.

// Longer than the companion takes: one still pending or running after this, it went.
export const STALE_MS = 20 * 60 * 1000;

const COLUMNS = ['repo', 'pr', 'head_sha', 'status', 'source', 'data', 'error', 'requested_by', 'requested_at', 'finished_at'] as const;
type Row = {
  repo: string;
  pr: number;
  head_sha: string;
  status: string;
  source: string | null;
  data: unknown;
  error: string | null;
  requested_by: string;
  requested_at: Date;
  finished_at: Date | null;
};

// One saved before #1149 has the old kinds: read as the new ones.
function dataOf(data: unknown): Presentation | null {
  if (!data) return null;

  const p = data as Presentation;

  return { ...p, findings: (p.findings ?? []).map((f) => ({ ...f, kind: kindOf(f.kind) ?? 'risk' })) };
}

function toPresentation(row: Row, now = Date.now()): PresentationRow {
  const open = row.status === 'pending' || row.status === 'running';
  const died = open && now - row.requested_at.getTime() > STALE_MS;
  return {
    repo: row.repo,
    pr: row.pr,
    headSha: row.head_sha,
    status: died ? 'failed' : (row.status as PresentationStatus),
    source: row.source as PresentationSource | null,
    data: dataOf(row.data),
    error: died ? 'la corrida se cortó sin terminar' : row.error,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

function told(db: Db, row: PresentationRow): PresentationRow {
  publishQuietly(db, { type: 'presentation', repo: row.repo, number: row.pr });
  return row;
}

type Key = { repo: string; pr: number; headSha: string };
const at = (db: Db, k: Key) => db.updateTable('pr_presentations').where('repo', '=', k.repo).where('pr', '=', k.pr).where('head_sha', '=', k.headSha);

// Asks for this head's. One being made is the one asked for (`existing`),
// unless its companion went; a finished one is made again only with `again`.
// `source`: 'run' on ronin's PR, which the workshop's session wrote; the
// companion says 'reading' if it has no such session.
export async function requestPresentation(
  db: Db,
  k: Key & { by: string; source: PresentationSource; again?: boolean },
): Promise<{ row: PresentationRow; existing: boolean }> {
  const current = await getPresentation(db, k);
  const busy = current && (current.status === 'pending' || current.status === 'running');
  if (current && (busy || (current.status === 'ready' && !k.again))) return { row: current, existing: true };
  const row = await db
    .insertInto('pr_presentations')
    .values({ repo: k.repo, pr: k.pr, head_sha: k.headSha, status: 'pending', source: k.source, requested_by: k.by })
    .onConflict((oc) =>
      oc.columns(['repo', 'pr', 'head_sha']).doUpdateSet({
        status: 'pending',
        source: k.source,
        data: null,
        error: null,
        requested_by: k.by,
        requested_at: sql<string>`now()`,
        finished_at: null,
      }),
    )
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  return { row: told(db, toPresentation(row)), existing: false };
}

export async function getPresentation(db: Db, k: Key): Promise<PresentationRow | null> {
  const row = await db
    .selectFrom('pr_presentations')
    .select(COLUMNS)
    .where('repo', '=', k.repo)
    .where('pr', '=', k.pr)
    .where('head_sha', '=', k.headSha)
    .executeTakeFirst();
  return row ? toPresentation(row) : null;
}

// What Archivos shows: the head's, or else the last one made of the PR.
export async function latestPresentation(db: Db, repo: string, pr: number, headSha: string): Promise<PresentationRow | null> {
  const own = await getPresentation(db, { repo, pr, headSha });
  if (own) return own;
  const row = await db
    .selectFrom('pr_presentations')
    .select(COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .orderBy('requested_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row ? toPresentation(row) : null;
}

// The companion takes the PR's newest one asked for, if it waits, now being made.
export async function claimPresentation(db: Db, repo: string, pr: number): Promise<PresentationRow | null> {
  const row = await db
    .updateTable('pr_presentations')
    .set({ status: 'running' })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'pending')
    .where('requested_at', '>', sql<Date>`now() - ${`${STALE_MS / 1000} seconds`}::interval`)
    .where(
      'head_sha',
      '=',
      db
        .selectFrom('pr_presentations')
        .select('head_sha')
        .where('repo', '=', repo)
        .where('pr', '=', pr)
        .where('status', '=', 'pending')
        .orderBy('requested_at', 'desc')
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returning(COLUMNS)
    .executeTakeFirst();

  return row ? told(db, toPresentation(row)) : null;
}

// What's still waiting when the companion can't go on: each fails, with why.
export async function failPresentations(db: Db, repo: string, pr: number, error: string): Promise<void> {
  const rows = await db
    .updateTable('pr_presentations')
    .set({ status: 'failed', error: error.slice(0, 300), finished_at: sql<string>`now()` })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['pending', 'running'])
    .returning(COLUMNS)
    .execute();
  for (const row of rows) told(db, toPresentation(row));
}

// `source`: whose words it ended up being.
export async function finishPresentation(db: Db, k: Key, outcome: { data: Presentation; source: PresentationSource } | { error: string }): Promise<void> {
  const row = await at(db, k)
    .set({
      ...('source' in outcome ? { source: outcome.source } : {}),
      status: 'data' in outcome ? 'ready' : 'failed',
      data: 'data' in outcome ? JSON.stringify(outcome.data) : null,
      error: 'error' in outcome ? outcome.error : null,
      finished_at: sql<string>`now()`,
    })
    .returning(COLUMNS)
    .executeTakeFirst();
  if (row) told(db, toPresentation(row));
}
