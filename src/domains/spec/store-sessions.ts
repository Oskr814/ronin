import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { RONIN, SPEC_EVENT, type PrState, type SpecFile, type SpecOutcome, type SpecSession, type SpecStatus, type SpecView } from './store-types.js';

// A spec's sessions (store.ts): one per time a spec is asked for on an issue.

type SessionRow = {
  id: string;
  repo: string;
  issue: string;
  issue_number: number | null;
  issue_key: string;
  work_id: string | null;
  item: string;
  app_name: string | null;
  requested_by: string;
  status: string;
  outcome: string | null;
  branch: string;
  base_sha: string | null;
  spec_dir: string;
  checkout: string | null;
  pid: number | null;
  agent_session: string | null;
  files: unknown;
  pr_number: number | null;
  cost_usd: number;
  agent_ms: number;
  error: string | null;
  stopped_by: string | null;
  pr_state: string | null;
  pr_requested_by: string | null;
  head_sha: string | null;
  started_at: Date;
  active_at: Date;
  ended_at: Date | null;
};

function toSession(row: SessionRow): SpecSession {
  return {
    id: row.id,
    repo: row.repo,
    issue: row.issue,
    issueNumber: row.issue_number,
    issueKey: row.issue_key,
    workId: row.work_id,
    item: row.item,
    appName: row.app_name,
    requestedBy: row.requested_by,
    status: row.status as SpecStatus,
    outcome: row.outcome as SpecOutcome | null,
    branch: row.branch,
    baseSha: row.base_sha,
    specDir: row.spec_dir,
    checkout: row.checkout,
    pid: row.pid,
    agentSession: row.agent_session,
    files: (row.files ?? []) as SpecFile[],
    prNumber: row.pr_number,
    prState: row.pr_state as PrState | null,
    prRequestedBy: row.pr_requested_by,
    headSha: row.head_sha,
    costUsd: Number(row.cost_usd),
    agentMs: row.agent_ms,
    error: row.error,
    stoppedBy: row.stopped_by,
    startedAt: row.started_at.toISOString(),
    activeAt: row.active_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

export function changed(db: Db, session: { id: string; repo: string; issue: string }): void {
  publishQuietly(db, { type: SPEC_EVENT, repo: session.repo, issue: session.issue, session: session.id });
}

export class SpecTaken extends Error {
  constructor(readonly by: string) {
    super(`este issue ya tiene un spec en curso, que pidió ${by}`);
  }
}

export interface NewSession {
  repo: string;
  issue: string;
  issueNumber: number | null;
  issueKey: string;
  workId: string | null;
  item: string;
  appName: string | null;
  requestedBy: string;
  branch: string;
  specDir: string;
}

// A new session, starting. Refused when the issue has one that isn't closed.
export async function createSession(db: Db, s: NewSession): Promise<SpecSession> {
  const id = randomBytes(9).toString('base64url');
  try {
    const row = await db
      .insertInto('spec_sessions')
      .values({
        id,
        repo: s.repo,
        issue: s.issue,
        issue_number: s.issueNumber,
        issue_key: s.issueKey,
        work_id: s.workId,
        item: s.item,
        app_name: s.appName,
        requested_by: s.requestedBy,
        branch: s.branch,
        spec_dir: s.specDir,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const session = toSession(row as SessionRow);
    changed(db, session);

    return session;
  } catch (error) {
    const open = await openSessionOf(db, s.repo, s.issue);
    if (open) throw new SpecTaken(open.requestedBy);
    throw error;
  }
}

export async function getSession(db: Db, id: string): Promise<SpecSession | null> {
  const row = await db.selectFrom('spec_sessions').selectAll().where('id', '=', id).executeTakeFirst();

  return row ? toSession(row as SessionRow) : null;
}

// The issue's session that isn't closed, if there's one.
export async function openSessionOf(db: Db, repo: string, issue: string): Promise<SpecSession | null> {
  const row = await db
    .selectFrom('spec_sessions')
    .selectAll()
    .where('repo', '=', repo)
    .where('issue', '=', issue)
    .where('status', '<>', 'closed')
    .executeTakeFirst();

  return row ? toSession(row as SessionRow) : null;
}

// The issue's last session, open or not: what its page shows.
export async function lastSessionOf(db: Db, repo: string, issue: string): Promise<SpecSession | null> {
  const row = await db
    .selectFrom('spec_sessions')
    .selectAll()
    .where('repo', '=', repo)
    .where('issue', '=', issue)
    .orderBy('started_at', 'desc')
    .executeTakeFirst();

  return row ? toSession(row as SessionRow) : null;
}

// The sessions that aren't closed, of a repo or of all: what the sidebar marks.
export async function openSessions(db: Db, repo?: string): Promise<SpecSession[]> {
  let q = db.selectFrom('spec_sessions').selectAll().where('status', '<>', 'closed');
  if (repo) q = q.where('repo', '=', repo);

  return (await q.execute()).map((row) => toSession(row as SessionRow));
}

export interface SessionPatch {
  status?: SpecStatus;
  outcome?: SpecOutcome;
  baseSha?: string;
  checkout?: string | null;
  pid?: number | null;
  agentSession?: string;
  files?: SpecFile[];
  prNumber?: number;
  prState?: PrState | null;
  prRequestedBy?: string | null;
  headSha?: string;
  costUsd?: number;
  agentMs?: number;
  error?: string | null;
  stoppedBy?: string;
  active?: boolean;
}

export async function updateSession(db: Db, id: string, patch: SessionPatch): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.status) set.status = patch.status;
  if (patch.status === 'closed') set.ended_at = sql`now()`;
  if (patch.outcome) set.outcome = patch.outcome;
  if (patch.baseSha) set.base_sha = patch.baseSha;
  if (patch.checkout !== undefined) set.checkout = patch.checkout;
  if (patch.pid !== undefined) set.pid = patch.pid;
  if (patch.agentSession) set.agent_session = patch.agentSession;
  if (patch.files) set.files = JSON.stringify(patch.files);
  if (patch.prNumber !== undefined) set.pr_number = patch.prNumber;
  if (patch.prState !== undefined) set.pr_state = patch.prState;
  if (patch.prRequestedBy !== undefined) set.pr_requested_by = patch.prRequestedBy;
  if (patch.headSha) set.head_sha = patch.headSha;
  if (patch.costUsd !== undefined) set.cost_usd = patch.costUsd;
  if (patch.agentMs !== undefined) set.agent_ms = patch.agentMs;
  if (patch.error !== undefined) set.error = patch.error;
  if (patch.stoppedBy) set.stopped_by = patch.stoppedBy;
  if (patch.active) set.active_at = sql`now()`;
  if (Object.keys(set).length === 0) return;

  const row = await db.updateTable('spec_sessions').set(set).where('id', '=', id).returning(['id', 'repo', 'issue']).executeTakeFirst();
  if (row) changed(db, row);
}

// Who starts its process: only one caller gets it, from `from` (an idle
// session, or an open one whose process is gone, by its pid). True for the
// one that did.
export async function claimStart(db: Db, id: string, from: { status: 'idle' } | { status: 'open'; pid: number | null }): Promise<boolean> {
  let q = db.updateTable('spec_sessions').set({ status: 'starting', pid: null }).where('id', '=', id).where('status', '=', from.status);
  if (from.status === 'open') q = from.pid === null ? q.where('pid', 'is', null) : q.where('pid', '=', from.pid);
  const row = await q.returning(['id', 'repo', 'issue']).executeTakeFirst();
  if (row) changed(db, row);

  return row !== undefined;
}
// The repo's specs that aren't closed, with whether ronin is on them.
export async function specViews(db: Db, repo: string): Promise<SpecView[]> {
  const rows = await db
    .selectFrom('spec_sessions as s')
    .select(['s.id', 's.issue', 's.requested_by', 's.pr_number', 's.pr_state', 's.files'])
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom('spec_messages as m')
            .select('m.n')
            .whereRef('m.session_id', '=', 's.id')
            .where((w) =>
              w.or([
                w.and([w('m.author', '=', RONIN), w('m.status', '=', 'working')]),
                w.and([w('m.author', '<>', RONIN), w('m.status', 'in', ['queued', 'taken'])]),
              ]),
            ),
        )
        .as('working'),
    )
    .where('s.repo', '=', repo)
    .where('s.status', '<>', 'closed')
    .execute();

  return rows.map((r) => ({
    id: r.id,
    issue: r.issue,
    requestedBy: r.requested_by,
    working: Boolean(r.working) || r.pr_state === 'requested' || r.pr_state === 'opening',
    prNumber: r.pr_number,
    prState: r.pr_state as PrState | null,
    drafted: ((r.files ?? []) as unknown[]).length > 0,
  }));
}

// Someone asks for the pull request: once, while there's none and nobody asked.
export async function requestPr(db: Db, id: string, by: string): Promise<boolean> {
  const row = await db
    .updateTable('spec_sessions')
    .set({ pr_state: 'requested', pr_requested_by: by })
    .where('id', '=', id)
    .where('status', '<>', 'closed')
    .where('pr_state', 'is', null)
    .where('pr_number', 'is', null)
    .returning(['id', 'repo', 'issue'])
    .executeTakeFirst();
  if (row) changed(db, row);

  return row !== undefined;
}

// The open sessions with a pull request: what the tick checks for its merge.
export async function sessionsWithPr(db: Db, repo: string): Promise<SpecSession[]> {
  const rows = await db
    .selectFrom('spec_sessions')
    .selectAll()
    .where('repo', '=', repo)
    .where('status', '<>', 'closed')
    .where('pr_number', 'is not', null)
    .execute();

  return rows.map((row) => toSession(row as SessionRow));
}
