import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import type { ChangeActionKind, ChangeAsked, ChangePick, ChangesView, PrChange, PrChangeAction, PrChangeStatus } from './types.js';

// The changes asked of a PR's companion (#898, part 6) and what's asked of
// them, for everyone who opens the PR. One person at a time asks for
// changes: whoever has some not sent yet is their owner until they're sent,
// discarded or kept apart.

export const MAX_CHANGE_REQUEST = 2000;
export const MAX_CHANGE_REPLY = 6000;
// Without a request or an action of their owner for this long, the pending
// changes go to a branch apart and the workshop is free again.
export const CHANGES_IDLE_MS = 60 * 60_000;
// A change or an action still going long after: its process went.
const STALE_MS = 20 * 60_000;

export class ChangeRefused extends Error {}

// The ones the owner has: asked and not done yet, or committed and not sent.
const OPEN: PrChangeStatus[] = ['pending', 'working', 'done'];

const COLUMNS = [
  'id',
  'repo',
  'pr',
  'head_sha',
  'path',
  'line_from',
  'line_to',
  'quote',
  'request',
  'status',
  'reply',
  'subject',
  'commit_sha',
  'files',
  'error',
  'asked_by',
  'asked_at',
  'page',
  'pick',
  'question_id',
] as const;
type Row = {
  id: string;
  repo: string;
  pr: number;
  head_sha: string;
  path: string | null;
  line_from: number | null;
  line_to: number | null;
  quote: string;
  request: string;
  status: string;
  reply: string | null;
  subject: string | null;
  commit_sha: string | null;
  files: string[] | null;
  error: string | null;
  asked_by: string;
  asked_at: Date;
  page: string | null;
  pick: ChangePick | null;
  question_id: string | null;
};

export type StoredChange = PrChange & { repo: string; pr: number };

function toChange(row: Row, now = Date.now()): StoredChange {
  const died = (row.status === 'pending' || row.status === 'working') && now - row.asked_at.getTime() > STALE_MS;

  return {
    id: String(row.id),
    repo: row.repo,
    pr: row.pr,
    headSha: row.head_sha,
    path: row.path,
    from: row.line_from,
    to: row.line_to,
    quote: row.quote,
    request: row.request,
    status: died ? 'failed' : (row.status as PrChangeStatus),
    reply: row.reply,
    subject: row.subject,
    commitSha: row.commit_sha,
    files: row.files ?? [],
    error: died ? 'el cambio se cortó: vuelve a pedirlo' : row.error,
    askedBy: row.asked_by,
    askedAt: row.asked_at.toISOString(),
    page: row.page,
    pick: row.pick,
    questionId: row.question_id === null ? null : String(row.question_id),
  };
}

const ACTION_COLUMNS = ['id', 'action', 'status', 'result', 'error', 'asked_by', 'asked_at', 'message', 'squash'] as const;
type ActionRow = {
  id: string;
  action: string;
  status: string;
  result: string | null;
  error: string | null;
  asked_by: string;
  asked_at: Date;
  message: string | null;
  squash: boolean;
};

export type StoredAction = PrChangeAction & { message: string | null; squash: boolean };

const toAction = (row: ActionRow): StoredAction => ({
  id: String(row.id),
  action: row.action as ChangeActionKind,
  status: row.status as PrChangeAction['status'],
  result: row.result,
  error: row.error,
  askedBy: row.asked_by,
  askedAt: row.asked_at.toISOString(),
  message: row.message,
  squash: row.squash,
});

export const toldChanges = (db: Db, repo: string, pr: number) => publishQuietly(db, { type: 'pr-changes', repo, number: pr });

const touch = (db: Db, repo: string, pr: number, at: 'now' | null = 'now') =>
  db
    .insertInto('pr_companions')
    .values({ repo, pr, changes_at: at ? sql<string>`now()` : null })
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet({ changes_at: at ? sql<string>`now()` : null }))
    .execute();

// Who has changes going or not sent on the PR; null if nobody.
export async function changesOwner(db: Db, repo: string, pr: number): Promise<string | null> {
  const row = await db
    .selectFrom('pr_changes')
    .select('asked_by')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', OPEN)
    .where((eb) => eb.or([eb('status', '=', 'done'), eb('asked_at', '>', sql<Date>`now() - ${`${STALE_MS / 1000} seconds`}::interval`)]))
    .orderBy('asked_at')
    .limit(1)
    .executeTakeFirst();

  return row?.asked_by ?? null;
}

export async function askChange(db: Db, asked: ChangeAsked, by: string): Promise<StoredChange> {
  const owner = await changesOwner(db, asked.repo, asked.pr);
  if (owner && owner !== by)
    throw new ChangeRefused(`${owner} tiene cambios sin enviar en este pull request: hasta que los envíe o los descarte, solo esa persona pide cambios`);

  // What ronin offered in a thread is made once.
  if (asked.questionId && (await db.selectFrom('pr_changes').select('id').where('question_id', '=', asked.questionId).executeTakeFirst()))
    throw new ChangeRefused('ese cambio ya se pidió');

  const row = await db
    .insertInto('pr_changes')
    .values({
      repo: asked.repo,
      pr: asked.pr,
      head_sha: asked.headSha,
      path: asked.path,
      line_from: asked.from,
      line_to: asked.to,
      quote: asked.quote,
      request: asked.request,
      page: asked.page ?? null,
      pick: asked.pick ? JSON.stringify(asked.pick) : null,
      question_id: asked.questionId ?? null,
      status: 'pending',
      asked_by: by,
    })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  await touch(db, asked.repo, asked.pr);
  toldChanges(db, asked.repo, asked.pr);

  return toChange(row);
}

export async function listChanges(db: Db, repo: string, pr: number): Promise<ChangesView> {
  const rows = await db.selectFrom('pr_changes').select(COLUMNS).where('repo', '=', repo).where('pr', '=', pr).orderBy('asked_at', 'desc').limit(100).execute();
  const actions = await db
    .selectFrom('pr_change_actions')
    .select(ACTION_COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .orderBy('asked_at', 'desc')
    .limit(10)
    .execute();
  const owner = await changesOwner(db, repo, pr);
  const stamp = await db.selectFrom('pr_companions').select('changes_at').where('repo', '=', repo).where('pr', '=', pr).executeTakeFirst();
  const changes = rows.map((row) => toChange(row)).reverse();
  const pending = changes.some((c) => c.status === 'done');

  return {
    changes,
    actions: actions.map((row) => {
      const { message: _, squash: __, ...action } = toAction(row);
      return action;
    }),
    owner,
    keepsAt: pending && stamp?.changes_at ? new Date(stamp.changes_at.getTime() + CHANGES_IDLE_MS).toISOString() : null,
  };
}

// The committed changes not sent yet, oldest first.
export async function pendingChanges(db: Db, repo: string, pr: number): Promise<StoredChange[]> {
  const rows = await db
    .selectFrom('pr_changes')
    .select(COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'done')
    .orderBy('asked_at')
    .execute();

  return rows.map((row) => toChange(row));
}

// The oldest change waiting, now being made.
export async function claimNextChange(db: Db, repo: string, pr: number): Promise<StoredChange | null> {
  const row = await db
    .updateTable('pr_changes')
    .set({ status: 'working' })
    .where(
      'id',
      '=',
      db
        .selectFrom('pr_changes')
        .select('id')
        .where('repo', '=', repo)
        .where('pr', '=', pr)
        .where('status', '=', 'pending')
        .orderBy('asked_at')
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returning(COLUMNS)
    .executeTakeFirst();
  if (!row) return null;

  toldChanges(db, repo, pr);

  return toChange(row);
}

export type ChangeOutcome =
  | { status: 'done'; reply: string; subject: string; commitSha: string; files: string[]; costUsd: number | null }
  | { status: 'nothing'; reply: string; costUsd: number | null }
  | { status: 'failed'; error: string }
  // A run had the workshop: it waits again.
  | { status: 'pending' };

export async function finishChange(db: Db, id: string, outcome: ChangeOutcome): Promise<void> {
  const row = await db
    .updateTable('pr_changes')
    .set({
      status: outcome.status,
      reply: 'reply' in outcome ? outcome.reply.slice(0, MAX_CHANGE_REPLY) : null,
      subject: outcome.status === 'done' ? outcome.subject : null,
      commit_sha: outcome.status === 'done' ? outcome.commitSha : null,
      files: outcome.status === 'done' ? JSON.stringify(outcome.files) : null,
      error: outcome.status === 'failed' ? outcome.error.slice(0, 300) : null,
      cost_usd: 'costUsd' in outcome ? outcome.costUsd : null,
      done_at: outcome.status === 'pending' ? null : sql<string>`now()`,
    })
    .where('id', '=', id)
    .returning(['repo', 'pr'])
    .executeTakeFirst();
  if (!row) return;

  if (outcome.status !== 'pending') await touch(db, row.repo, row.pr);
  toldChanges(db, row.repo, row.pr);
}

// The pending changes, sent, discarded or kept apart; or the last one, undone.
export async function closeChanges(db: Db, repo: string, pr: number, status: 'sent' | 'discarded' | 'kept', note?: string): Promise<void> {
  await db
    .updateTable('pr_changes')
    .set({ status, ...(note ? { error: note } : {}) })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'done')
    .execute();
  await touch(db, repo, pr, null);
  toldChanges(db, repo, pr);
}

export async function undoneChange(db: Db, id: string): Promise<void> {
  await db.updateTable('pr_changes').set({ status: 'undone' }).where('id', '=', id).execute();
}

// What's asked of the pending changes. Their owner only; `keep` is ronin's.
export async function askChangeAction(
  db: Db,
  repo: string,
  pr: number,
  action: ChangeActionKind,
  by: string,
  opts: { message?: string; squash?: boolean } = {},
): Promise<PrChangeAction> {
  const pending = await pendingChanges(db, repo, pr);
  if (!pending.length) throw new ChangeRefused('no hay cambios sin enviar');
  if (action !== 'keep' && pending[0]!.askedBy !== by)
    throw new ChangeRefused(`los cambios sin enviar son de ${pending[0]!.askedBy}: solo esa persona los envía o los descarta`);
  if (action === 'send' && opts.squash !== false && !opts.message?.trim()) throw new ChangeRefused('falta el mensaje del commit');

  const row = await db
    .insertInto('pr_change_actions')
    .values({ repo, pr, action, message: opts.message?.trim() ?? null, squash: opts.squash !== false, status: 'pending', asked_by: by })
    .returning(ACTION_COLUMNS)
    .executeTakeFirstOrThrow();
  if (action !== 'keep') await touch(db, repo, pr);
  toldChanges(db, repo, pr);
  const { message: _, squash: __, ...view } = toAction(row);

  return view;
}

export async function claimNextAction(db: Db, repo: string, pr: number): Promise<StoredAction | null> {
  const row = await db
    .updateTable('pr_change_actions')
    .set({ status: 'running' })
    .where(
      'id',
      '=',
      db
        .selectFrom('pr_change_actions')
        .select('id')
        .where('repo', '=', repo)
        .where('pr', '=', pr)
        .where('status', '=', 'pending')
        .orderBy('asked_at')
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returning(ACTION_COLUMNS)
    .executeTakeFirst();

  return row ? toAction(row) : null;
}

export async function finishAction(
  db: Db,
  repo: string,
  pr: number,
  id: string,
  outcome: { result: string | null } | { error: string } | 'again',
): Promise<void> {
  await db
    .updateTable('pr_change_actions')
    .set(
      outcome === 'again'
        ? { status: 'pending' }
        : {
            status: 'error' in outcome ? 'failed' : 'done',
            result: 'result' in outcome ? outcome.result : null,
            error: 'error' in outcome ? outcome.error.slice(0, 300) : null,
            done_at: sql<string>`now()`,
          },
    )
    .where('id', '=', id)
    .execute();
  toldChanges(db, repo, pr);
}

// What a process that went left half done, back to waiting.
export async function requeueChanges(db: Db, repo: string, pr: number): Promise<void> {
  await db.updateTable('pr_changes').set({ status: 'pending' }).where('repo', '=', repo).where('pr', '=', pr).where('status', '=', 'working').execute();
  await db.updateTable('pr_change_actions').set({ status: 'pending' }).where('repo', '=', repo).where('pr', '=', pr).where('status', '=', 'running').execute();
}

// Whether a change or an action waits for the companion.
export async function changesWait(db: Db, repo: string, pr: number): Promise<boolean> {
  const recent = sql<Date>`now() - ${`${STALE_MS / 1000} seconds`}::interval`;
  const [change, action] = await Promise.all([
    db
      .selectFrom('pr_changes')
      .select('id')
      .where('repo', '=', repo)
      .where('pr', '=', pr)
      .where('status', 'in', ['pending', 'working'])
      .where('asked_at', '>', recent)
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom('pr_change_actions')
      .select('id')
      .where('repo', '=', repo)
      .where('pr', '=', pr)
      .where('status', 'in', ['pending', 'running'])
      .limit(1)
      .executeTakeFirst(),
  ]);

  return Boolean(change || action);
}

// What still waits when the process can't go on: it fails, with why.
export async function failWaitingChanges(db: Db, repo: string, pr: number, error: string): Promise<void> {
  const why = error.slice(0, 300);
  await db
    .updateTable('pr_changes')
    .set({ status: 'failed', error: why, done_at: sql<string>`now()` })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['pending', 'working'])
    .execute();
  await db
    .updateTable('pr_change_actions')
    .set({ status: 'failed', error: why, done_at: sql<string>`now()` })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['pending', 'running'])
    .execute();
  toldChanges(db, repo, pr);
}

// The PRs of `repo` whose pending changes nobody touched for CHANGES_IDLE_MS.
export async function idleChanges(db: Db, repo: string): Promise<number[]> {
  const rows = await db
    .selectFrom('pr_companions')
    .select('pr')
    .where('repo', '=', repo)
    .where('changes_at', '<', sql<Date>`now() - ${`${CHANGES_IDLE_MS / 1000} seconds`}::interval`)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('pr_changes')
          .select('id')
          .whereRef('pr_changes.repo', '=', 'pr_companions.repo')
          .whereRef('pr_changes.pr', '=', 'pr_companions.pr')
          .where('pr_changes.status', '=', 'done'),
      ),
    )
    // Not while an action is waiting: a keep asked already, or the owner's.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('pr_change_actions')
            .select('id')
            .whereRef('pr_change_actions.repo', '=', 'pr_companions.repo')
            .whereRef('pr_change_actions.pr', '=', 'pr_companions.pr')
            .where('pr_change_actions.status', 'in', ['pending', 'running']),
        ),
      ),
    )
    .execute();

  return rows.map((row) => row.pr);
}
