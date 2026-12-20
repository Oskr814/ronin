import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import type { LineText } from './anchor.js';
import { saveFindings, type NewFinding, type Saved } from './store.js';
import type { FindingAnswer, FindingKind } from './types.js';

// The answers of the chat that mark a PR's code (#1149, part 5): a question
// about the PR gets a short answer, and the lines that hold it up stay
// marked. What the code covers is a «covered» mark; a gap it finds is a
// finding like the others, kept until it's resolved. Each answer keeps
// which ones it left (pr_finding_answers): the page shows the marks of the
// one looked at.

export interface AnswerKey {
  repo: string;
  pr: number;
  conversationId: string;
  // The person's message it answers.
  answerTo: number;
}

// One already there on the same line is the same: the answer points to it instead of repeating it.
export async function markAnswer(db: Db, a: AnswerKey & { headSha: string; marks: NewFinding[]; lineText: LineText }): Promise<Saved> {
  const saved = await saveFindings(db, { repo: a.repo, pr: a.pr, headSha: a.headSha, origin: 'question', findings: a.marks, lineText: a.lineText });
  const ids = [...new Set(saved.ids.filter((id): id is string => id !== null))];
  if (ids.length) {
    await db
      .insertInto('pr_finding_answers')
      .values(ids.map((id) => ({ finding_id: id, conversation_id: a.conversationId, answer_to: a.answerTo })))
      .onConflict((oc) => oc.doNothing())
      .execute();
    publishQuietly(db, { type: 'findings', repo: a.repo, number: a.pr });
  }

  return saved;
}

// The PR's answers that marked its code, the last one first.
export async function answersOf(db: Db, repo: string, pr: number): Promise<FindingAnswer[]> {
  const rows = await db
    .selectFrom('pr_finding_answers as a')
    .innerJoin('pr_findings as f', 'f.id', 'a.finding_id')
    .select(['a.conversation_id', 'a.answer_to', 'a.finding_id', 'a.created_at'])
    .where('f.repo', '=', repo)
    .where('f.pr', '=', pr)
    .orderBy('a.created_at', 'desc')
    .execute();

  const out = new Map<string, FindingAnswer>();
  for (const r of rows) {
    const key = `${r.conversation_id}#${r.answer_to}`;
    const known = out.get(key) ?? { conversation: r.conversation_id, n: r.answer_to, ids: [] };
    known.ids.push(r.finding_id);
    out.set(key, known);
  }

  return [...out.values()];
}

// What each answer of a conversation marked, by the message it answers, for the chips under it.
export interface AnswerMark {
  id: string;
  path: string;
  line: number;
  kind: FindingKind;
}

export async function marksOfConversation(db: Db, conversationId: string): Promise<Map<number, AnswerMark[]>> {
  const rows = await db
    .selectFrom('pr_finding_answers as a')
    .innerJoin('pr_findings as f', 'f.id', 'a.finding_id')
    .select(['a.answer_to', 'f.id', 'f.path', 'f.line_from', 'f.kind'])
    .where('a.conversation_id', '=', conversationId)
    .orderBy('f.path')
    .orderBy('f.line_from')
    .execute();

  const out = new Map<number, AnswerMark[]>();
  for (const r of rows) out.set(r.answer_to, [...(out.get(r.answer_to) ?? []), { id: r.id, path: r.path, line: r.line_from, kind: r.kind as FindingKind }]);

  return out;
}

// Added to the chat: shown from now on, whichever answer is looked at.
export async function talkedAbout(db: Db, repo: string, ids: string[]): Promise<void> {
  if (!ids.length) return;

  const rows = await db
    .updateTable('pr_findings')
    .set({ talked: true, updated_at: sql<string>`now()` })
    .where('repo', '=', repo)
    .where('id', 'in', ids)
    .where('talked', '=', false)
    .returning('pr')
    .execute();
  for (const pr of new Set(rows.map((r) => r.pr))) publishQuietly(db, { type: 'findings', repo, number: pr });
}
