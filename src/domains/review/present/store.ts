import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import type { Presentation, PresentationRow, PresentationStatus, PresentationSource } from './types.js';

// A PR's presentation (#479), one per head it was made at: asked from
// Archivos, made by its worker (worker.ts), read by every screen on the PR.
// A new head doesn't touch the one before: the tablero shows it as of an
// earlier version until someone presents again.

// Longer than any run takes: one still pending or running after this, its worker died.
export const STALE_MS = 2 * 60 * 60 * 1000;

const COLUMNS = ['repo', 'pr', 'head_sha', 'status', 'source', 'data', 'error', 'run_ids', 'requested_by', 'requested_at', 'finished_at'] as const;
type Row = {
  repo: string;
  pr: number;
  head_sha: string;
  status: string;
  source: string | null;
  data: unknown;
  error: string | null;
  run_ids: unknown;
  requested_by: string;
  requested_at: Date;
  finished_at: Date | null;
};

function toPresentation(row: Row, now = Date.now()): PresentationRow {
  const open = row.status === 'pending' || row.status === 'running';
  const died = open && now - row.requested_at.getTime() > STALE_MS;
  return {
    repo: row.repo,
    pr: row.pr,
    headSha: row.head_sha,
    status: died ? 'failed' : (row.status as PresentationStatus),
    source: row.source as PresentationSource | null,
    data: (row.data ?? null) as Presentation | null,
    error: died ? 'la corrida se cortó sin terminar' : row.error,
    runIds: (row.run_ids ?? []) as string[],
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
// unless its worker died; a finished one is made again only with `again`.
export async function requestPresentation(db: Db, k: Key & { by: string; again?: boolean }): Promise<{ row: PresentationRow; existing: boolean }> {
  const current = await getPresentation(db, k);
  const busy = current && (current.status === 'pending' || current.status === 'running');
  if (current && (busy || (current.status === 'ready' && !k.again))) return { row: current, existing: true };
  const row = await db
    .insertInto('pr_presentations')
    .values({ repo: k.repo, pr: k.pr, head_sha: k.headSha, status: 'pending', requested_by: k.by })
    .onConflict((oc) =>
      oc.columns(['repo', 'pr', 'head_sha']).doUpdateSet({
        status: 'pending',
        source: null,
        data: null,
        error: null,
        run_ids: '[]',
        requested_by: k.by,
        requested_at: sql<string>`now()`,
        finished_at: null,
        agent_session: null,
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

// Its worker took it: whose words it is, from the start.
export async function startPresentation(db: Db, k: Key, source: PresentationSource): Promise<void> {
  const row = await at(db, k).set({ status: 'running', source }).returning(COLUMNS).executeTakeFirst();
  if (row) told(db, toPresentation(row));
}

export async function addPresentationRun(db: Db, k: Key, runId: string): Promise<void> {
  await at(db, k)
    .set({ run_ids: sql<string>`run_ids || ${JSON.stringify([runId])}::jsonb` })
    .execute();
}

// `session`: the agent's that made it (#841), for its questions to go on from.
export async function finishPresentation(db: Db, k: Key, outcome: { data: Presentation; session?: string } | { error: string }): Promise<void> {
  const row = await at(db, k)
    .set({
      status: 'data' in outcome ? 'ready' : 'failed',
      data: 'data' in outcome ? JSON.stringify(outcome.data) : null,
      error: 'error' in outcome ? outcome.error : null,
      agent_session: 'data' in outcome ? (outcome.session ?? null) : null,
      finished_at: sql<string>`now()`,
    })
    .returning(COLUMNS)
    .executeTakeFirst();
  if (row) told(db, toPresentation(row));
}

// The agent's session that made this head's (#841), while it's ready.
export async function presentationSession(db: Db, k: Key): Promise<string | null> {
  const row = await db
    .selectFrom('pr_presentations')
    .select(['agent_session', 'status'])
    .where('repo', '=', k.repo)
    .where('pr', '=', k.pr)
    .where('head_sha', '=', k.headSha)
    .executeTakeFirst();

  return row?.status === 'ready' ? row.agent_session : null;
}

// The PRs of a repo with a presentation asked for since `since`: their sessions stay (sessions.ts).
export async function presentedSince(db: Db, repo: string, since: Date): Promise<Set<number>> {
  const rows = await db.selectFrom('pr_presentations').select('pr').distinct().where('repo', '=', repo).where('requested_at', '>=', since).execute();

  return new Set(rows.map((r) => r.pr));
}
