import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { STALE_MS as PRESENTATION_STALE_MS } from '../present/store.js';
import type { PrQuestion, PrQuestionStatus } from './types.js';
import { changesWait } from './changes-store.js';

// What was asked of a PR's companion (#898) about some lines before the
// chat took those questions (#959), read as it was, for everyone who opens
// the PR; and the companion's own row: when someone last looked at the PR,
// and when its process was launched and last said it's up.

export const MAX_PR_QUOTE = 2000;

// A question left without an answer: its process went.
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

function toQuestion(row: Row, now = Date.now()): PrQuestion {
  const open = row.status === 'pending' || row.status === 'answering';
  const died = open && now - row.asked_at.getTime() > STALE_MS;

  return {
    id: String(row.id),
    headSha: row.head_sha,
    path: row.path,
    from: row.line_from,
    to: row.line_to,
    quote: row.quote,
    question: row.question,
    answer: row.answer,
    status: died ? 'failed' : (row.status as PrQuestionStatus),
    error: died ? 'la respuesta se cortó' : row.error,
    askedBy: row.asked_by,
    askedAt: row.asked_at.toISOString(),
    parentId: row.parent_id === null ? null : String(row.parent_id),
    proposedChange: row.proposed_change,
    resolvedBy: row.resolved_by,
  };
}

export async function listPrQuestions(db: Db, repo: string, pr: number): Promise<PrQuestion[]> {
  const rows = await db.selectFrom('pr_questions').select(COLUMNS).where('repo', '=', repo).where('pr', '=', pr).orderBy('asked_at').execute();

  return rows.map((row) => toQuestion(row));
}

// A presentation a process that went left half done, back to waiting: the
// next one (the only one, by its lock) takes it (part 3).
export async function requeue(db: Db, repo: string, pr: number): Promise<void> {
  const presentations = await db
    .updateTable('pr_presentations')
    .set({ status: 'pending' })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'running')
    .returning('head_sha')
    .execute();
  if (presentations.length) publishQuietly(db, { type: 'presentation', repo, number: pr });
}

// Whether a presentation, a change or an action on the changes waits for
// the PR's companion.
export async function somethingWaits(db: Db, repo: string, pr: number): Promise<boolean> {
  const presentation = await db
    .selectFrom('pr_presentations')
    .select('head_sha')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['pending', 'running'])
    .where('requested_at', '>', sql<Date>`now() - ${`${PRESENTATION_STALE_MS / 1000} seconds`}::interval`)
    .limit(1)
    .executeTakeFirst();

  return Boolean(presentation) || changesWait(db, repo, pr);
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
