import type { InferResponseType } from 'hono/client';
import type { client } from '@apps/dashboard/src/api.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';

// The review of an import (#1292) as the person corrects it: what the server
// found, and on top of it only what they changed.

export type Review = InferResponseType<typeof client.api.imports.$get, 200>;
export type ReviewIssue = Review['issues'][number];
export type ReviewPr = ReviewIssue['prs'][number];

export interface Pick {
  repo: string;
  prs: number[];
}
export type Edits = Record<string, Pick>;

export const importable = (issue: ReviewIssue) => issue.repo !== null;

// Its repo and its pull requests, as they stand. The repo chosen for the
// ones nothing tells is the review's first until the person changes it.
export function pickOf(issue: ReviewIssue, edits: Edits): Pick {
  const repo = issue.repo ?? '';

  return edits[issue.id] ?? { repo, prs: issue.prs.filter((p) => p.picked && p.repo === repo).map((p) => p.number) };
}

// A pull request marked in an issue, or taken off it. It's of one only: marked in another, it leaves that one.
export function toggled(review: Review, edits: Edits, issue: ReviewIssue, pr: ReviewPr): Edits {
  const own = pickOf(issue, edits);
  if (own.prs.includes(pr.number)) return { ...edits, [issue.id]: { ...own, prs: own.prs.filter((n) => n !== pr.number) } };

  const next = { ...edits, [issue.id]: { ...own, prs: [...own.prs, pr.number] } };
  for (const other of review.issues) {
    const had = pickOf(other, edits);
    if (other.id !== issue.id && had.repo === pr.repo && had.prs.includes(pr.number)) next[other.id] = { ...had, prs: had.prs.filter((n) => n !== pr.number) };
  }

  return next;
}

// Moved to another repo, it keeps what was found there.
export const moved = (edits: Edits, issue: ReviewIssue, repo: string): Edits => ({
  ...edits,
  [issue.id]: { repo, prs: issue.prs.filter((p) => p.repo === repo && !p.unsure && p.why !== 'mention').map((p) => p.number) },
});

// The ones of several issues that nobody has marked in any yet.
export function unresolved(review: Review, edits: Edits, issue: ReviewIssue): ReviewPr[] {
  const picked = new Set(
    review.issues.flatMap((i) => {
      const { repo, prs } = pickOf(i, edits);
      return prs.map((n) => `${repo}#${n}`);
    }),
  );
  const { repo } = pickOf(issue, edits);

  return issue.prs.filter((p) => p.unsure && p.repo === repo && !picked.has(`${p.repo}#${p.number}`));
}

export const totals = (review: Review, edits: Edits) => ({
  issues: review.issues.filter((i) => importable(i) && !i.inRonin).length,
  prs: review.issues.filter(importable).reduce((sum, i) => sum + pickOf(i, edits).prs.length, 0),
});

export const counted = (n: number, said: { one: string; many: string }) => `${n} ${n === 1 ? said.one : said.many}`;

// Why it's there, next to it.
export function whyText(pr: ReviewPr, w: Words): string {
  if (pr.why === 'branch') return 'por su rama';
  if (pr.why === 'closes') return `dice que cierra ${w.issue.the}`;

  return 'solo lo menciona';
}
