import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';

// A live edit session on a preview (#752), as the dashboard and the session's
// own process read it. The process (daemon.ts) is the one that writes while
// the session lives; the dashboard opens it and reads it.

export type LiveStatus = 'starting' | 'open' | 'finishing' | 'closed';
// 'empty': finished with nothing pending. 'kept': closed without finishing,
// its pending changes on a branch apart (`leftover`).
export type LiveOutcome = 'committed' | 'amended' | 'discarded' | 'empty' | 'kept' | 'failed' | 'lost';
export type CloseReason = 'idle' | 'closed' | 'lost';
export type LeftoverState = 'kept' | 'resumed' | 'applied' | 'discarded';
export type LiveRole = 'owner' | 'viewer';

// A pending change, as the dashboard's Archivos shows it.
export interface LiveFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  // The requests that touched it, by number.
  requests: number[];
}

export interface LiveSession {
  id: string;
  repo: string;
  prNumber: number;
  owner: string;
  status: LiveStatus;
  outcome: LiveOutcome | null;
  baseSha: string | null;
  headRef: string | null;
  appName: string | null;
  previewUrl: string | null;
  pid: number | null;
  files: LiveFile[];
  requests: number;
  costUsd: number;
  agentMs: number;
  commitSha: string | null;
  error: string | null;
  startedAt: string;
  activeAt: string;
  endedAt: string | null;
  // How the API reaches its process (0047): never shown to the dashboard.
  control: { port: number; token: string } | null;
  // What it left on a branch apart when it closed without finishing (0048).
  leftover: { branch: string; sha: string; state: LeftoverState } | null;
  closeReason: CloseReason | null;
  closedBy: string | null;
}

export interface LivePick {
  // What the person sees of it: its tag and text, and where it comes from when the page knows.
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

export type LiveRequestStatus = 'working' | 'done' | 'stopped' | 'failed' | 'undone';

export interface LiveRequest {
  n: number;
  text: string;
  pick: LivePick | null;
  status: LiveRequestStatus;
  steps: string[];
  reply: string | null;
  startedAt: string;
  endedAt: string | null;
}

// The worker that starts a session's process (worker.ts), by its name for
// launchWorker: importing worker.ts would run it in the importer's process.
export const LIVE_WORKER = 'domains/live-edit/worker';

// How long a link to enter lasts.
export const TOKEN_TTL_MS = 10 * 60_000;

type SessionRow = {
  id: string;
  repo: string;
  pr_number: number;
  owner: string;
  status: string;
  outcome: string | null;
  base_sha: string | null;
  head_ref: string | null;
  app_name: string | null;
  preview_url: string | null;
  pid: number | null;
  files: unknown;
  requests: number;
  cost_usd: number;
  agent_ms: number;
  commit_sha: string | null;
  error: string | null;
  started_at: Date;
  active_at: Date;
  ended_at: Date | null;
  control_port: number | null;
  control_token: string | null;
  leftover_branch: string | null;
  leftover_sha: string | null;
  leftover_state: string | null;
  close_reason: string | null;
  closed_by: string | null;
};

function toSession(row: SessionRow): LiveSession {
  return {
    id: row.id,
    repo: row.repo,
    prNumber: row.pr_number,
    owner: row.owner,
    status: row.status as LiveStatus,
    outcome: row.outcome as LiveOutcome | null,
    baseSha: row.base_sha,
    headRef: row.head_ref,
    appName: row.app_name,
    previewUrl: row.preview_url,
    pid: row.pid,
    files: (row.files ?? []) as LiveFile[],
    requests: row.requests,
    costUsd: Number(row.cost_usd),
    agentMs: row.agent_ms,
    commitSha: row.commit_sha,
    error: row.error,
    startedAt: row.started_at.toISOString(),
    activeAt: row.active_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
    control: row.control_port && row.control_token ? { port: row.control_port, token: row.control_token } : null,
    leftover:
      row.leftover_branch && row.leftover_sha
        ? { branch: row.leftover_branch, sha: row.leftover_sha, state: (row.leftover_state ?? 'kept') as LeftoverState }
        : null,
    closeReason: row.close_reason as CloseReason | null,
    closedBy: row.closed_by,
  };
}

// The dashboard's streams tell its pages, which read it again (#641).
function changed(db: Db, repo: string, prNumber: number): void {
  publishQuietly(db, { type: 'live', repo, number: prNumber });
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export class SessionTaken extends Error {
  constructor(readonly owner: string) {
    super(`ya hay una sesión en vivo en esta preview, de ${owner}`);
  }
}

// A new session, starting. Refused when the preview has one that isn't closed.
export async function createSession(db: Db, opts: { repo: string; prNumber: number; owner: string }): Promise<LiveSession> {
  const id = randomBytes(9).toString('base64url');
  try {
    const row = await db
      .insertInto('live_sessions')
      .values({ id, repo: opts.repo, pr_number: opts.prNumber, owner: opts.owner })
      .returningAll()
      .executeTakeFirstOrThrow();
    changed(db, opts.repo, opts.prNumber);

    return toSession(row as SessionRow);
  } catch (error) {
    const open = await openSessionOf(db, opts.repo, opts.prNumber);
    if (open) throw new SessionTaken(open.owner);
    throw error;
  }
}

export async function getSession(db: Db, id: string): Promise<LiveSession | null> {
  const row = await db.selectFrom('live_sessions').selectAll().where('id', '=', id).executeTakeFirst();

  return row ? toSession(row as SessionRow) : null;
}

// The preview's session that isn't closed, if there's one.
export async function openSessionOf(db: Db, repo: string, prNumber: number): Promise<LiveSession | null> {
  const row = await db
    .selectFrom('live_sessions')
    .selectAll()
    .where('repo', '=', repo)
    .where('pr_number', '=', prNumber)
    .where('status', '<>', 'closed')
    .executeTakeFirst();

  return row ? toSession(row as SessionRow) : null;
}

// The changes the preview's last sessions left on a branch apart and nobody
// took up, applied or discarded yet: the newest first.
export async function keptOf(db: Db, repo: string, prNumber?: number): Promise<LiveSession[]> {
  let q = db.selectFrom('live_sessions').selectAll().where('repo', '=', repo).where('leftover_state', '=', 'kept');
  if (prNumber !== undefined) q = q.where('pr_number', '=', prNumber);

  return (await q.orderBy('ended_at', 'desc').execute()).map((row) => toSession(row as SessionRow));
}

// A newer session kept its changes on the same branch apart: what earlier
// ones kept there is gone.
export async function supersedeKept(db: Db, repo: string, prNumber: number, keptBy: string): Promise<void> {
  await db
    .updateTable('live_sessions')
    .set({ leftover_state: 'discarded' })
    .where('repo', '=', repo)
    .where('pr_number', '=', prNumber)
    .where('leftover_state', '=', 'kept')
    .where('id', '<>', keptBy)
    .execute();
}

// The preview's last session, closed: whose changes a new one may find in the checkout.
export async function lastClosedOf(db: Db, repo: string, prNumber: number): Promise<LiveSession | null> {
  const row = await db
    .selectFrom('live_sessions')
    .selectAll()
    .where('repo', '=', repo)
    .where('pr_number', '=', prNumber)
    .where('status', '=', 'closed')
    .orderBy('ended_at', 'desc')
    .executeTakeFirst();

  return row ? toSession(row as SessionRow) : null;
}

// The repo's sessions that aren't closed: what the dashboard marks on its rows.
export async function openSessions(db: Db, repo?: string): Promise<LiveSession[]> {
  let q = db.selectFrom('live_sessions').selectAll().where('status', '<>', 'closed');
  if (repo) q = q.where('repo', '=', repo);

  return (await q.execute()).map((row) => toSession(row as SessionRow));
}

export interface SessionPatch {
  status?: LiveStatus;
  outcome?: LiveOutcome;
  baseSha?: string;
  headRef?: string;
  appName?: string;
  previewUrl?: string;
  pid?: number | null;
  files?: LiveFile[];
  requests?: number;
  costUsd?: number;
  agentMs?: number;
  commitSha?: string;
  error?: string | null;
  active?: boolean;
  control?: { port: number; token: string } | null;
  leftover?: { branch: string; sha: string };
  leftoverState?: LeftoverState;
  closeReason?: CloseReason;
  closedBy?: string;
}

export async function updateSession(db: Db, id: string, patch: SessionPatch): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.status) set.status = patch.status;
  if (patch.status === 'closed') set.ended_at = sql`now()`;
  if (patch.outcome) set.outcome = patch.outcome;
  if (patch.baseSha) set.base_sha = patch.baseSha;
  if (patch.headRef) set.head_ref = patch.headRef;
  if (patch.appName) set.app_name = patch.appName;
  if (patch.previewUrl) set.preview_url = patch.previewUrl;
  if (patch.pid !== undefined) set.pid = patch.pid;
  if (patch.files) set.files = JSON.stringify(patch.files);
  if (patch.requests !== undefined) set.requests = patch.requests;
  if (patch.costUsd !== undefined) set.cost_usd = patch.costUsd;
  if (patch.agentMs !== undefined) set.agent_ms = patch.agentMs;
  if (patch.commitSha) set.commit_sha = patch.commitSha;
  if (patch.error !== undefined) set.error = patch.error;
  if (patch.active) set.active_at = sql`now()`;
  if (patch.leftover) {
    set.leftover_branch = patch.leftover.branch;
    set.leftover_sha = patch.leftover.sha;
    set.leftover_state = 'kept';
  }
  if (patch.leftoverState) set.leftover_state = patch.leftoverState;
  if (patch.closeReason) set.close_reason = patch.closeReason;
  if (patch.closedBy) set.closed_by = patch.closedBy;
  if (patch.control !== undefined) {
    set.control_port = patch.control?.port ?? null;
    set.control_token = patch.control?.token ?? null;
  }
  if (Object.keys(set).length === 0) return;

  const row = await db.updateTable('live_sessions').set(set).where('id', '=', id).returning(['repo', 'pr_number']).executeTakeFirst();
  if (row) changed(db, row.repo, row.pr_number);
}

// --- requests ---

type RequestRow = {
  n: number;
  text: string;
  pick: unknown;
  status: string;
  steps: unknown;
  reply: string | null;
  started_at: Date;
  ended_at: Date | null;
};

function toRequest(row: RequestRow): LiveRequest {
  return {
    n: row.n,
    text: row.text,
    pick: (row.pick ?? null) as LivePick | null,
    status: row.status as LiveRequestStatus,
    steps: (row.steps ?? []) as string[],
    reply: row.reply,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

export async function addRequest(db: Db, sessionId: string, req: { n: number; text: string; pick: LivePick | null }): Promise<void> {
  await db
    .insertInto('live_requests')
    .values({ session_id: sessionId, n: req.n, text: req.text, pick: req.pick ? JSON.stringify(req.pick) : null })
    .execute();
}

export async function updateRequest(
  db: Db,
  sessionId: string,
  n: number,
  patch: { status?: LiveRequestStatus; steps?: string[]; reply?: string | null },
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.status) set.status = patch.status;
  if (patch.status && patch.status !== 'working' && patch.status !== 'undone') set.ended_at = sql`now()`;
  if (patch.steps) set.steps = JSON.stringify(patch.steps);
  if (patch.reply !== undefined) set.reply = patch.reply;
  if (Object.keys(set).length === 0) return;

  await db.updateTable('live_requests').set(set).where('session_id', '=', sessionId).where('n', '=', n).execute();
}

export async function listRequests(db: Db, sessionId: string): Promise<LiveRequest[]> {
  const rows = await db.selectFrom('live_requests').selectAll().where('session_id', '=', sessionId).orderBy('n').execute();

  return rows.map((row) => toRequest(row as RequestRow));
}

// --- links to enter ---

// A link of one use for `login` to enter the session's preview: the token
// goes in the URL, only its hash is kept.
export async function issueToken(db: Db, sessionId: string, login: string, role: LiveRole, now = new Date()): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await db
    .insertInto('live_tokens')
    .values({ hash: hashToken(token), session_id: sessionId, login, role, expires_at: new Date(now.getTime() + TOKEN_TTL_MS).toISOString() })
    .execute();

  return token;
}

// Spends the token: who it was for, once, before it expires. Null otherwise.
export async function useToken(db: Db, sessionId: string, token: string, now = new Date()): Promise<{ login: string; role: LiveRole } | null> {
  const row = await db
    .updateTable('live_tokens')
    .set({ used_at: now.toISOString() })
    .where('hash', '=', hashToken(token))
    .where('session_id', '=', sessionId)
    .where('used_at', 'is', null)
    .where('expires_at', '>', now)
    .returning(['login', 'role'])
    .executeTakeFirst();

  return row ? { login: row.login, role: row.role as LiveRole } : null;
}
