import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { STALE_MS } from './store.js';
import type { AskedQuestion, QuestionStatus } from './types.js';

// What's asked about a part of a PR's presentation (#479), and ronin's
// answer: by the part's file and its place among the file's parts, at the
// head the presentation was made for. Everyone walking it sees them. And
// the parts each person marked as convincing, only theirs.

export interface PartRef {
  repo: string;
  pr: number;
  headSha: string;
  path: string;
  part: number;
}

export const MAX_QUESTION = 1000;

const COLUMNS = ['id', 'repo', 'pr', 'head_sha', 'path', 'part', 'question', 'answer', 'status', 'error', 'run_id', 'asked_by', 'asked_at'] as const;
type Row = {
  id: string;
  repo: string;
  pr: number;
  head_sha: string;
  path: string;
  part: number;
  question: string;
  answer: string | null;
  status: string;
  error: string | null;
  run_id: string | null;
  asked_by: string;
  asked_at: Date;
};

function toQuestion(row: Row, now = Date.now()): AskedQuestion {
  // Still unanswered long after: its worker died.
  const died = row.status === 'pending' && now - row.asked_at.getTime() > STALE_MS;
  return {
    id: String(row.id),
    path: row.path,
    part: row.part,
    question: row.question,
    answer: row.answer,
    status: died ? 'failed' : (row.status as QuestionStatus),
    error: died ? 'la corrida se cortó sin responder' : row.error,
    runId: row.run_id,
    askedBy: row.asked_by,
    askedAt: row.asked_at.toISOString(),
  };
}

const told = (db: Db, repo: string, pr: number) => publishQuietly(db, { type: 'presentation', repo, number: pr });

export async function askQuestion(db: Db, at: PartRef, question: string, by: string): Promise<AskedQuestion & PartRef> {
  const row = await db
    .insertInto('presentation_questions')
    .values({ repo: at.repo, pr: at.pr, head_sha: at.headSha, path: at.path, part: at.part, question, status: 'pending', asked_by: by })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  told(db, at.repo, at.pr);
  return { ...toQuestion(row), ...at };
}

export async function getQuestion(db: Db, id: string): Promise<(AskedQuestion & PartRef) | null> {
  const row = await db.selectFrom('presentation_questions').select(COLUMNS).where('id', '=', id).executeTakeFirst();
  return row ? { ...toQuestion(row), repo: row.repo, pr: row.pr, headSha: row.head_sha, path: row.path, part: row.part } : null;
}

export async function listQuestions(db: Db, repo: string, pr: number, headSha: string): Promise<AskedQuestion[]> {
  const rows = await db
    .selectFrom('presentation_questions')
    .select(COLUMNS)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('head_sha', '=', headSha)
    .orderBy('asked_at')
    .execute();
  return rows.map((row) => toQuestion(row));
}

export async function noteQuestionRun(db: Db, id: string, runId: string): Promise<void> {
  await db.updateTable('presentation_questions').set({ run_id: runId }).where('id', '=', id).execute();
}

export async function finishQuestion(db: Db, id: string, outcome: { answer: string } | { error: string }): Promise<void> {
  const row = await db
    .updateTable('presentation_questions')
    .set({
      status: 'answer' in outcome ? 'answered' : 'failed',
      answer: 'answer' in outcome ? outcome.answer : null,
      error: 'error' in outcome ? outcome.error : null,
      answered_at: sql<string>`now()`,
    })
    .where('id', '=', id)
    .returning(['repo', 'pr'])
    .executeTakeFirst();
  if (row) told(db, row.repo, row.pr);
}

// "Me convence": on, or taken back.
export async function setReviewed(db: Db, at: PartRef, login: string, on: boolean): Promise<void> {
  if (on) {
    await db
      .insertInto('presentation_reviewed')
      .values({ repo: at.repo, pr: at.pr, head_sha: at.headSha, path: at.path, part: at.part, login })
      .onConflict((oc) => oc.doNothing())
      .execute();
  } else {
    await db
      .deleteFrom('presentation_reviewed')
      .where('repo', '=', at.repo)
      .where('pr', '=', at.pr)
      .where('head_sha', '=', at.headSha)
      .where('path', '=', at.path)
      .where('part', '=', at.part)
      .where('login', '=', login)
      .execute();
  }
}

// The parts this person marked, as "path#part".
export async function listReviewed(db: Db, repo: string, pr: number, headSha: string, login: string): Promise<string[]> {
  const rows = await db
    .selectFrom('presentation_reviewed')
    .select(['path', 'part'])
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('head_sha', '=', headSha)
    .where('login', '=', login)
    .orderBy('at')
    .execute();
  return rows.map((r) => `${r.path}#${r.part}`);
}
