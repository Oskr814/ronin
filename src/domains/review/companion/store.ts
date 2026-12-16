import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { STALE_MS as PRESENTATION_STALE_MS } from '../present/store.js';
import type { Asked, PrQuestion, PrQuestionStatus } from './types.js';
import { changesWait } from './changes-store.js';

// What's asked of a PR's companion (#898) and its answers, for everyone who
// opens the PR; and the companion's own row: when someone last looked at
// the PR, and when its process was launched and last said it's up.

// The dashboard's boxes take as much (AskedThread.tsx, DraftComments.tsx).
export const MAX_PR_QUESTION = 4000;
// The change an answer proposes, as it was before questions got longer.
const MAX_PROPOSED_CHANGE = 1000;
export const MAX_PR_QUOTE = 2000;
export const MAX_ANSWER = 6000;

// A question without an answer long after: its process went.
export const STALE_MS = 15 * 60 * 1000;

const COLUMNS = [
  'id',
  'repo',
  'pr',
  'head_sha',
  'path',
  'line_from',
  'line_to',
  'quote',
  'question',
  'answer',
  'status',
  'error',
  'asked_by',
  'asked_at',
  'parent_id',
  'proposed_change',
  'resolved_by',
] as const;
type Row = {
  id: string;
  repo: string;
  pr: number;
  head_sha: string;
  path: string;
  line_from: number | null;
  line_to: number | null;
  quote: string;
  question: string;
  answer: string | null;
  status: string;
  error: string | null;
  asked_by: string;
  asked_at: Date;
  parent_id: string | null;
  proposed_change: string | null;
  resolved_by: string | null;
};

export type StoredQuestion = PrQuestion & { repo: string; pr: number };

function toQuestion(row: Row, now = Date.now()): StoredQuestion {
  const open = row.status === 'pending' || row.status === 'answering';
  const died = open && now - row.asked_at.getTime() > STALE_MS;

  return {
    id: String(row.id),
    repo: row.repo,
    pr: row.pr,
    headSha: row.head_sha,
    path: row.path,
    from: row.line_from,
    to: row.line_to,
    quote: row.quote,
    question: row.question,
    answer: row.answer,
    status: died ? 'failed' : (row.status as PrQuestionStatus),
    error: died ? 'la respuesta se cortó: vuelve a preguntar' : row.error,
    askedBy: row.asked_by,
    askedAt: row.asked_at.toISOString(),
    parentId: row.parent_id === null ? null : String(row.parent_id),
    proposedChange: row.proposed_change,
    resolvedBy: row.resolved_by,
  };
}

const told = (db: Db, repo: string, pr: number) => publishQuietly(db, { type: 'pr-questions', repo, number: pr });

export async function askPrQuestion(db: Db, q: Asked, by: string): Promise<StoredQuestion> {
  const row = await db
    .insertInto('pr_questions')
    .values({
      repo: q.repo,
      pr: q.pr,
      head_sha: q.headSha,
      path: q.path,
      line_from: q.from,
      line_to: q.to,
      quote: q.quote,
      question: q.question,
      status: 'pending',
      asked_by: by,
      parent_id: q.parentId ?? null,
    })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  // A reply in a resolved thread opens it again.
  if (q.parentId) await resolveThread(db, q.repo, q.pr, q.parentId, null);
  told(db, q.repo, q.pr);

  return toQuestion(row);
}

// A thread gone, with every question in it (they go with the one that opens
// it), for anyone who opens the PR. Anyone who can ask can delete one, as
// on GitHub whoever can write deletes a comment. A change made from it
// stays, without the link back. False when there's no such thread.
export async function deleteThread(db: Db, repo: string, pr: number, rootId: string): Promise<boolean> {
  const done = await db
    .deleteFrom('pr_questions')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('id', '=', rootId)
    .where('parent_id', 'is', null)
    .executeTakeFirst();
  told(db, repo, pr);

  return Number(done.numDeletedRows) > 0;
}

// A thread resolved by `by`, or open again (null), on the question that
// opens it. False when there's no such thread.
export async function resolveThread(db: Db, repo: string, pr: number, rootId: string, by: string | null): Promise<boolean> {
  const done = await db
    .updateTable('pr_questions')
    .set({ resolved_by: by, resolved_at: by ? sql`now()` : null })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('id', '=', rootId)
    .where('parent_id', 'is', null)
    .executeTakeFirst();
  told(db, repo, pr);

  return Number(done.numUpdatedRows) > 0;
}

export async function listPrQuestions(db: Db, repo: string, pr: number): Promise<PrQuestion[]> {
  const rows = await db.selectFrom('pr_questions').select(COLUMNS).where('repo', '=', repo).where('pr', '=', pr).orderBy('asked_at').execute();

  return rows.map((row) => toQuestion(row));
}

// A thread: the question that opened it, then what was asked after, in order.
export async function prThread(db: Db, repo: string, pr: number, rootId: string): Promise<StoredQuestion[]> {
  const rows = await db
    .selectFrom('pr_questions')
    .select(COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where((w) => w.or([w('id', '=', rootId), w('parent_id', '=', rootId)]))
    .orderBy('asked_at')
    .orderBy('id')
    .execute();

  return rows.map((row) => toQuestion(row));
}

export async function prQuestion(db: Db, repo: string, pr: number, id: string): Promise<StoredQuestion | null> {
  const row = await db.selectFrom('pr_questions').select(COLUMNS).where('repo', '=', repo).where('pr', '=', pr).where('id', '=', id).executeTakeFirst();

  return row ? toQuestion(row) : null;
}

// The question that opened the thread `id` is in (itself, if it opened one).
export async function threadOpener(db: Db, repo: string, pr: number, id: string): Promise<StoredQuestion | null> {
  const row = await db
    .selectFrom('pr_questions')
    .select(COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where(
      'id',
      '=',
      db
        .selectFrom('pr_questions')
        .select(sql<string>`coalesce(parent_id, id)`.as('id'))
        .where('id', '=', id),
    )
    .executeTakeFirst();

  return row ? toQuestion(row) : null;
}

// The oldest one waiting, now being answered; null when none waits.
export async function claimNext(db: Db, repo: string, pr: number): Promise<StoredQuestion | null> {
  const row = await db
    .updateTable('pr_questions')
    .set({ status: 'answering' })
    .where(
      'id',
      '=',
      db
        .selectFrom('pr_questions')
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

  told(db, repo, pr);

  return toQuestion(row);
}

export async function finishPrQuestion(
  db: Db,
  id: string,
  outcome: { answer: string; costUsd: number | null; proposedChange?: string | null } | { error: string },
): Promise<void> {
  const row = await db
    .updateTable('pr_questions')
    .set({
      status: 'answer' in outcome ? 'answered' : 'failed',
      answer: 'answer' in outcome ? outcome.answer.slice(0, MAX_ANSWER) : null,
      proposed_change: 'answer' in outcome ? (outcome.proposedChange?.slice(0, MAX_PROPOSED_CHANGE) ?? null) : null,
      error: 'error' in outcome ? outcome.error.slice(0, 300) : null,
      cost_usd: 'answer' in outcome ? outcome.costUsd : null,
      answered_at: sql<string>`now()`,
    })
    .where('id', '=', id)
    .returning(['repo', 'pr'])
    .executeTakeFirst();
  if (row) told(db, row.repo, row.pr);
}

// What a process that went left half done, back to waiting: the next one
// (the only one, by its lock) takes it. A presentation too (part 3).
export async function requeue(db: Db, repo: string, pr: number): Promise<void> {
  const questions = await db
    .updateTable('pr_questions')
    .set({ status: 'pending' })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'answering')
    .returning('id')
    .execute();
  const presentations = await db
    .updateTable('pr_presentations')
    .set({ status: 'pending' })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'running')
    .returning('head_sha')
    .execute();
  if (questions.length) told(db, repo, pr);
  if (presentations.length) publishQuietly(db, { type: 'presentation', repo, number: pr });
}

// Whether a question, a presentation, a change or an action on the changes
// waits for the PR's companion.
export async function somethingWaits(db: Db, repo: string, pr: number): Promise<boolean> {
  const [q, p] = await Promise.all([
    db
      .selectFrom('pr_questions')
      .select('id')
      .where('repo', '=', repo)
      .where('pr', '=', pr)
      .where('status', 'in', ['pending', 'answering'])
      .where('asked_at', '>', sql<Date>`now() - ${`${STALE_MS / 1000} seconds`}::interval`)
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom('pr_presentations')
      .select('head_sha')
      .where('repo', '=', repo)
      .where('pr', '=', pr)
      .where('status', 'in', ['pending', 'running'])
      .where('requested_at', '>', sql<Date>`now() - ${`${PRESENTATION_STALE_MS / 1000} seconds`}::interval`)
      .limit(1)
      .executeTakeFirst(),
  ]);

  return Boolean(q || p) || changesWait(db, repo, pr);
}

// What's still waiting when the process can't go on: each fails, with why.
export async function failWaiting(db: Db, repo: string, pr: number, error: string): Promise<void> {
  const rows = await db
    .updateTable('pr_questions')
    .set({ status: 'failed', error: error.slice(0, 300), answered_at: sql<string>`now()` })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['pending', 'answering'])
    .returning('id')
    .execute();
  if (rows.length) told(db, repo, pr);
}

type Stamp = 'watched_at' | 'launched_at' | 'beat_at';

export async function stampCompanion(db: Db, repo: string, pr: number, column: Stamp, at: 'now' | null = 'now'): Promise<void> {
  const value = at ? sql<string>`now()` : null;
  await db
    .insertInto('pr_companions')
    .values({ repo, pr, [column]: value })
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet({ [column]: value }))
    .execute();
}

// How long ago each stamp was, in ms; null for one never set.
export async function companionAges(db: Db, repo: string, pr: number): Promise<Record<Stamp, number | null>> {
  const row = await db
    .selectFrom('pr_companions')
    .select(['watched_at', 'launched_at', 'beat_at'])
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .executeTakeFirst();
  const age = (at: Date | null | undefined) => (at ? Date.now() - at.getTime() : null);

  return { watched_at: age(row?.watched_at), launched_at: age(row?.launched_at), beat_at: age(row?.beat_at) };
}
