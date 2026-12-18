import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { keptChanges, keptWhere } from './kept-store.js';
import type { ChangeActionKind, ChangeAsked, ChangePick, ChangesView, PrChange, PrChangeAction, PrChangeStatus, SendHow } from './types.js';
import type { StoredQuestion } from './store.js';

// The changes asked of a PR's companion (#898, part 6) and what's asked of
// them, for everyone who opens the PR. One person at a time asks for
// changes: whoever has some not sent yet is their owner until they're sent
// or discarded. Kept apart by ronin (#1028), they're still theirs: brought
// back, dropped or asked again (`kept-store.ts`).

export { broughtBack, closeKept, closeOrphanChanges, keptChanges, prsWithChanges } from './kept-store.js';

export const MAX_CHANGE_REQUEST = 2000;
export const MAX_CHANGE_REPLY = 6000;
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

// One asked in the chat (#1079) is its session's, not the companion's: it
// went when that session's process did, however long it takes.
const chatAlive = sql<boolean | null>`case when pr_changes.conversation_id is null then null else exists (
  select 1 from conversation_sessions s
  where s.conversation_id = pr_changes.conversation_id and s.login = pr_changes.asked_by and s.pid is not null
) end`;
const LISTED = [...COLUMNS, chatAlive.as('chat_alive')];

function toChange(row: Row & { chat_alive?: boolean | null }, now = Date.now()): StoredChange {
  const going = row.status === 'pending' || row.status === 'working';
  const died = going && (row.chat_alive === undefined || row.chat_alive === null ? now - row.asked_at.getTime() > STALE_MS : !row.chat_alive);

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

const ACTION_COLUMNS = ['id', 'action', 'status', 'result', 'error', 'asked_by', 'asked_at', 'message', 'squash', 'into_sha'] as const;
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
  into_sha: string | null;
};

// `message`: the commit's, sending; ronin's run that needed the workshop, keeping.
export type StoredAction = PrChangeAction & { message: string | null; squash: boolean; intoSha: string | null };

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
  intoSha: row.into_sha,
});

const asView = (row: ActionRow): PrChangeAction => {
  const { message: _, squash: __, intoSha: ___, ...view } = toAction(row);

  return view;
};

const recent = () => sql<Date>`now() - ${`${STALE_MS / 1000} seconds`}::interval`;

export const toldChanges = (db: Db, repo: string, pr: number) => publishQuietly(db, { type: 'pr-changes', repo, number: pr });

// Who has changes going or not sent on the PR; null if nobody.
export async function changesOwner(db: Db, repo: string, pr: number): Promise<string | null> {
  const row = await db
    .selectFrom('pr_changes')
    .select('asked_by')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', OPEN)
    .where((eb) => eb.or([eb('status', '=', 'done'), sql<boolean>`coalesce(${chatAlive}, pr_changes.asked_at > ${recent()})`]))
    .orderBy('asked_at')
    .limit(1)
    .executeTakeFirst();

  return row?.asked_by ?? null;
}

// Why `by` can't ask for a change on the PR now; null when they can. The
// companion's and the chat's (#1079) follow the same rules.
export async function changeRefusal(db: Db, repo: string, pr: number, by: string): Promise<string | null> {
  const owner = await changesOwner(db, repo, pr);
  if (owner && owner !== by) return `${owner} tiene cambios sin enviar en este pull request: hasta que los envíe o los descarte, solo esa persona pide cambios`;

  // One set apart at a time (#1028): their branch holds only those.
  if ((await keptChanges(db, repo, pr)).length) return 'hay cambios apartados en este pull request: antes de pedir otro, se traen de vuelta o se descartan';

  return null;
}

export async function askChange(db: Db, asked: ChangeAsked, by: string): Promise<StoredChange> {
  const refusal = await changeRefusal(db, asked.repo, asked.pr, by);
  if (refusal) throw new ChangeRefused(refusal);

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
  toldChanges(db, asked.repo, asked.pr);

  return toChange(row);
}

export async function listChanges(db: Db, repo: string, pr: number): Promise<ChangesView> {
  const rows = await db.selectFrom('pr_changes').select(LISTED).where('repo', '=', repo).where('pr', '=', pr).orderBy('asked_at', 'desc').limit(100).execute();
  const actions = await db
    .selectFrom('pr_change_actions')
    .select(ACTION_COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .orderBy('asked_at', 'desc')
    .limit(10)
    .execute();
  const owner = await changesOwner(db, repo, pr);
  const changes = rows.map((row) => toChange(row)).reverse();

  return { changes, actions: actions.map(asView), owner, kept: changes.some((c) => c.status === 'kept') ? await keptWhere(db, repo, pr) : null };
}

// The committed changes not sent yet, oldest first.
export async function pendingChanges(db: Db, repo: string, pr: number): Promise<StoredChange[]> {
  return changesIn(db, repo, pr, 'done');
}

// The ones of the PR in `status`, oldest first.
export async function changesIn(db: Db, repo: string, pr: number, status: 'done' | 'kept'): Promise<StoredChange[]> {
  const rows = await db
    .selectFrom('pr_changes')
    .select(LISTED)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', status)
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
        .where('conversation_id', 'is', null)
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
  toldChanges(db, repo, pr);
}

export async function undoneChange(db: Db, id: string): Promise<void> {
  await db.updateTable('pr_changes').set({ status: 'undone' }).where('id', '=', id).execute();
}

// The change the person agreed to in a question's thread: asked in their
// name, on the thread's lines, as clicking Hacer el cambio would. Why it
// can't be (someone else has changes, some are set apart), when it can't.
export async function askAgreedChange(db: Db, q: StoredQuestion, request: string): Promise<string | null> {
  const asked = { repo: q.repo, pr: q.pr, headSha: q.headSha, path: q.path, from: q.from, to: q.to, quote: q.quote, request, questionId: q.id };
  try {
    await askChange(db, asked, q.askedBy);

    return null;
  } catch (error) {
    if (error instanceof ChangeRefused) return error.message;
    throw error;
  }
}

// What's asked of the pending changes, or of the ones kept apart (#1028).
// Their owner only; `keep` is ronin's, with the run that needs the workshop.
export async function askChangeAction(
  db: Db,
  repo: string,
  pr: number,
  action: ChangeActionKind,
  by: string,
  opts: { how?: SendHow; why?: string } = {},
): Promise<PrChangeAction> {
  const onKept = action === 'bring' || action === 'drop' || action === 'redo';
  const changes = onKept ? await keptChanges(db, repo, pr) : await pendingChanges(db, repo, pr);
  if (!changes.length) throw new ChangeRefused(onKept ? 'no hay cambios apartados' : 'no hay cambios sin enviar');
  if (action !== 'keep' && changes[0]!.askedBy !== by)
    throw new ChangeRefused(`los cambios ${onKept ? 'apartados' : 'sin enviar'} son de ${changes[0]!.askedBy}: solo esa persona decide qué hacer con ellos`);
  if (action === 'bring' && (await pendingChanges(db, repo, pr)).length)
    throw new ChangeRefused('hay cambios sin enviar: antes de traer los apartados, se envían o se descartan');

  const how = action === 'send' ? (opts.how ?? null) : null;
  if (action === 'send' && !how) throw new ChangeRefused('falta cómo se envían');
  if (how && 'squash' in how && !how.squash.trim()) throw new ChangeRefused('falta el mensaje del commit');
  if (how && 'into' in how && !/^[0-9a-f]{7,40}$/.test(how.into)) throw new ChangeRefused('ese commit no es del pull request');

  const row = await db
    .insertInto('pr_change_actions')
    .values({
      repo,
      pr,
      action,
      message: how && 'squash' in how ? how.squash.trim() : action === 'keep' ? (opts.why ?? null) : null,
      squash: !how || !('each' in how),
      into_sha: how && 'into' in how ? how.into : null,
      status: 'pending',
      asked_by: by,
    })
    .returning(ACTION_COLUMNS)
    .executeTakeFirstOrThrow();
  toldChanges(db, repo, pr);

  return asView(row);
}

// Whether a keep is already asked and not done.
export async function keepAsked(db: Db, repo: string, pr: number): Promise<boolean> {
  const row = await db
    .selectFrom('pr_change_actions')
    .select('id')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('action', '=', 'keep')
    .where('status', 'in', ['pending', 'running'])
    .limit(1)
    .executeTakeFirst();

  return Boolean(row);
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

// What a process that went left half done, back to waiting. Not a chat's:
// its session's process makes it, or it went with it.
export async function requeueChanges(db: Db, repo: string, pr: number): Promise<void> {
  await db
    .updateTable('pr_changes')
    .set({ status: 'pending' })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'working')
    .where('conversation_id', 'is', null)
    .execute();
  await db.updateTable('pr_change_actions').set({ status: 'pending' }).where('repo', '=', repo).where('pr', '=', pr).where('status', '=', 'running').execute();
}

// Whether a change or an action waits for the companion.
export async function changesWait(db: Db, repo: string, pr: number): Promise<boolean> {
  const [change, action] = await Promise.all([
    db
      .selectFrom('pr_changes')
      .select('id')
      .where('repo', '=', repo)
      .where('pr', '=', pr)
      .where('status', 'in', ['pending', 'working'])
      .where('conversation_id', 'is', null)
      .where('asked_at', '>', recent())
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
    .where('conversation_id', 'is', null)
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
