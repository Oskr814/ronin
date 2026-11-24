import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';

// A spec's conversation (#772), as the dashboard and its own process read
// it. The API writes the team's messages and wakes the process; the process
// (daemon.ts) answers them, one turn at a time, and writes ronin's.

export type SpecStatus = 'starting' | 'open' | 'idle' | 'closed';
export type SpecOutcome = 'merged' | 'stopped' | 'failed';
// Its pull request: asked for, being opened (the spec checked first), open.
export type PrState = 'requested' | 'opening' | 'open';

// A file of the draft, as Archivos shows it.
export interface SpecFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  // The answer that last changed it, by its number.
  changedIn: number | null;
  // The whole file, when it's Markdown and not too big: Archivos shows it rendered.
  content?: string;
}

export interface SpecAttachment {
  name: string;
  type: string;
  size: number;
  // Where it's kept, in ronin's data: never shown to the dashboard.
  path: string;
}

export interface SpecSuggestion {
  text: string;
  recommended: boolean;
}

export interface SpecChange {
  file: string;
  section: string;
}

export type MessageStatus = 'queued' | 'taken' | 'done' | 'working' | 'failed' | 'notice';

export interface SpecMessage {
  n: number;
  author: string;
  text: string;
  attachments: SpecAttachment[];
  status: MessageStatus;
  steps: string[];
  suggestions: SpecSuggestion[];
  changed: SpecChange[];
  createdAt: string;
  endedAt: string | null;
}

export interface SpecSession {
  id: string;
  repo: string;
  // The issue as its branch names it: a GitHub issue's number, or a work's key in lowercase.
  issue: string;
  issueNumber: number | null;
  issueKey: string;
  workId: string | null;
  item: string;
  appName: string | null;
  requestedBy: string;
  status: SpecStatus;
  outcome: SpecOutcome | null;
  branch: string;
  baseSha: string | null;
  specDir: string;
  checkout: string | null;
  pid: number | null;
  agentSession: string | null;
  files: SpecFile[];
  prNumber: number | null;
  prState: PrState | null;
  prRequestedBy: string | null;
  headSha: string | null;
  costUsd: number;
  agentMs: number;
  error: string | null;
  stoppedBy: string | null;
  startedAt: string;
  activeAt: string;
  endedAt: string | null;
}

// The worker that starts a session's process (worker.ts), by its name for
// launchWorker: importing worker.ts would run it in the importer's process.
export const SPEC_WORKER = 'domains/spec/worker';

// What the bus says when something of a session changed: the dashboard
// reads it again, and its process (when it's up) looks for new messages.
export const SPEC_EVENT = 'spec';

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

function changed(db: Db, session: { id: string; repo: string; issue: string }): void {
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

// --- messages ---

type MessageRow = {
  n: number;
  author: string;
  text: string;
  attachments: unknown;
  status: string;
  steps: unknown;
  suggestions: unknown;
  changed: unknown;
  created_at: Date;
  ended_at: Date | null;
};

function toMessage(row: MessageRow): SpecMessage {
  return {
    n: row.n,
    author: row.author,
    text: row.text,
    attachments: (row.attachments ?? []) as SpecAttachment[],
    status: row.status as MessageStatus,
    steps: (row.steps ?? []) as string[],
    suggestions: (row.suggestions ?? []) as SpecSuggestion[],
    changed: (row.changed ?? []) as SpecChange[],
    createdAt: row.created_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

export const RONIN = 'ronin';

// A message at the end of the conversation: the team's, queued for the
// next turn; ronin's, working on an answer or a notice. Its number.
export async function addMessage(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  m: { author: string; text: string; status: MessageStatus; attachments?: SpecAttachment[] },
): Promise<number> {
  const at = m.status === 'notice' || m.status === 'done' ? new Date().toISOString() : null;
  const insert = () =>
    db
      .insertInto('spec_messages')
      .values({
        session_id: session.id,
        n: sql<number>`(select coalesce(max(n), 0) + 1 from spec_messages where session_id = ${session.id})`,
        author: m.author,
        text: m.text,
        attachments: JSON.stringify(m.attachments ?? []),
        status: m.status,
        ended_at: at,
      })
      .returning('n')
      .executeTakeFirstOrThrow();
  // The API (the team's) and the process (ronin's) may take the same number at once: the second goes again.
  let row: { n: number } | undefined;
  for (let attempt = 0; !row; attempt++) {
    try {
      row = await insert();
    } catch (error) {
      if (attempt >= 4 || (error as { code?: string }).code !== '23505') throw error;
    }
  }
  await db
    .updateTable('spec_sessions')
    .set({ active_at: sql`now()` })
    .where('id', '=', session.id)
    .execute();
  changed(db, session);

  return row.n;
}

export interface MessagePatch {
  text?: string;
  status?: MessageStatus;
  steps?: string[];
  suggestions?: SpecSuggestion[];
  changed?: SpecChange[];
}

export async function updateMessage(db: Db, session: Pick<SpecSession, 'id' | 'repo' | 'issue'>, n: number, patch: MessagePatch): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.text !== undefined) set.text = patch.text;
  if (patch.status) set.status = patch.status;
  if (patch.status && patch.status !== 'working' && patch.status !== 'queued' && patch.status !== 'taken') set.ended_at = sql`now()`;
  if (patch.steps) set.steps = JSON.stringify(patch.steps);
  if (patch.suggestions) set.suggestions = JSON.stringify(patch.suggestions);
  if (patch.changed) set.changed = JSON.stringify(patch.changed);
  if (Object.keys(set).length === 0) return;

  await db.updateTable('spec_messages').set(set).where('session_id', '=', session.id).where('n', '=', n).execute();
  changed(db, session);
}

export async function listMessages(db: Db, sessionId: string): Promise<SpecMessage[]> {
  const rows = await db.selectFrom('spec_messages').selectAll().where('session_id', '=', sessionId).orderBy('n').execute();

  return rows.map((row) => toMessage(row as MessageRow));
}

// The team's messages for the next turn, taken: every one queued, in order.
// What a process that was cut left taken and unanswered goes back first
// (`retake`, when a process starts).
export async function takeQueued(db: Db, sessionId: string, opts: { retake?: boolean } = {}): Promise<SpecMessage[]> {
  const from = opts.retake ? ['queued', 'taken'] : ['queued'];
  const rows = await db
    .updateTable('spec_messages')
    .set({ status: 'taken' })
    .where('session_id', '=', sessionId)
    .where('author', '<>', RONIN)
    .where('status', 'in', from)
    .returningAll()
    .execute();

  return rows.map((row) => toMessage(row as MessageRow)).sort((a, b) => a.n - b.n);
}

// Back to the queue: a turn that couldn't run (no quota, the process going).
export async function requeue(db: Db, sessionId: string, numbers: number[]): Promise<void> {
  if (!numbers.length) return;
  await db.updateTable('spec_messages').set({ status: 'queued' }).where('session_id', '=', sessionId).where('n', 'in', numbers).execute();
}

// ronin's answers a process that was cut left half-way: they failed.
export async function failWorking(db: Db, sessionId: string): Promise<void> {
  await db
    .updateTable('spec_messages')
    .set({ status: 'failed', ended_at: sql`now()` })
    .where('session_id', '=', sessionId)
    .where('author', '=', RONIN)
    .where('status', '=', 'working')
    .execute();
}

export async function hasQueued(db: Db, sessionId: string): Promise<boolean> {
  const row = await db
    .selectFrom('spec_messages')
    .select('n')
    .where('session_id', '=', sessionId)
    .where('author', '<>', RONIN)
    .where('status', 'in', ['queued', 'taken'])
    .executeTakeFirst();

  return row !== undefined;
}

// A spec under way, as the sidebar and the item's actions read it.
export interface SpecView {
  id: string;
  issue: string;
  requestedBy: string;
  // ronin is answering, or has messages to answer.
  working: boolean;
  prNumber: number | null;
  prState: PrState | null;
  // Whether ronin wrote anything yet: the pull request opens on something.
  drafted: boolean;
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
