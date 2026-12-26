import type { ExternalChange, ReviewDecision } from '@platform/integrations/contract/code.js';
import type { ChangeComment, ChangeDiscussion, SubmittedReviewState } from '@platform/integrations/contract/code-review.js';
import { reviewSaysSomething, visibleMarkdown } from '@platform/integrations/contract/change-body.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { prFiles } from './files.js';
import { noteChange } from './github.js';
import type { Discussion } from './types.js';
import { rootBranchOf } from './actions/branches.js';

// A PR's half of an item's page (#85), read by the code contract (#970):
// the change, its conversation and its files, at once. The page keeps the
// shape it had when it was one GitHub query (items/detail.ts).

// How many paths the page carries, to tell which app of ronin.app.json the
// PR is about (actions/list.ts): GitHub's query gave the first 100.
const MAX_PATHS = 100;

const STATES: Record<ExternalChange['state'], string> = { open: 'OPEN', closed: 'CLOSED', merged: 'MERGED' };

const DECISIONS: Record<ReviewDecision, NonNullable<Discussion['reviewDecision']>> = {
  approved: 'APPROVED',
  changes_requested: 'CHANGES_REQUESTED',
  review_required: 'REVIEW_REQUIRED',
};

const REVIEW_STATES: Record<SubmittedReviewState, string> = {
  approved: 'APPROVED',
  changes_requested: 'CHANGES_REQUESTED',
  commented: 'COMMENTED',
  dismissed: 'DISMISSED',
};

const DECIDED = ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'];

type Comment = Discussion['comments'][number];

const commentOf = (c: ChangeComment): Comment => ({ author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt.toISOString(), url: c.url });

// Each reviewer's latest decision, in the order they took it: a later
// comment-only review leaves it standing, a dismissal takes it away.
export function reviewerDecisions(reviews: Array<{ author: string; state: string; submittedAt: string }>): NonNullable<Discussion['decisions']> {
  const latest = new Map<string, string>();
  for (const r of [...reviews].sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))) {
    if (!r.author || !DECIDED.includes(r.state)) continue;
    latest.delete(r.author);
    latest.set(r.author, r.state);
  }

  return [...latest].flatMap(([author, state]) => (state === 'APPROVED' || state === 'CHANGES_REQUESTED' ? [{ author, state }] : []));
}

// The page's PR from what the contract reads. `paths`: its files, when
// they were read.
export function prDocOf(change: ExternalChange, talk: ChangeDiscussion, paths: string[] | null): Discussion {
  const all = talk.reviews.map((r) => ({
    author: r.author?.login ?? '',
    body: r.body,
    state: REVIEW_STATES[r.state],
    submittedAt: r.at.toISOString(),
    id: r.ref.id,
  }));

  return {
    number: change.number,
    title: change.title,
    body: change.body,
    author: change.author?.login ?? '',
    authorRef: change.author,
    createdAt: change.createdAt.toISOString(),
    url: change.url,
    state: STATES[change.state],
    isDraft: change.draft,
    comments: talk.comments.map((c) => ({ ...commentOf(c), id: c.ref.id })),
    mergeable: change.mergeable === null ? 'UNKNOWN' : change.mergeable ? 'MERGEABLE' : 'CONFLICTING',
    baseRefName: change.base,
    headRefName: change.branch,
    // Only the ones that say something: GitHub makes an empty review for
    // every batch of inline comments, and those are in `threads`. A body
    // that is only an HTML comment (a bot's marker) is empty too.
    // The body, as GitHub shows it: without the markers around its text.
    reviews: all.filter((r) => reviewSaysSomething(r.body, r.state)).map((r) => ({ ...r, body: visibleMarkdown(r.body) })),
    decisions: reviewerDecisions(all),
    reviewDecision: change.reviewDecision ? DECISIONS[change.reviewDecision] : '',
    threads: talk.threads.map((t) => ({
      path: t.path,
      line: t.line ?? t.originalLine,
      isResolved: t.resolved,
      isOutdated: t.outdated,
      url: t.url,
      comments: t.comments.map(commentOf),
    })),
    changedFiles: change.changedFiles,
    ...(paths ? { files: paths.slice(0, MAX_PATHS) } : {}),
  };
}

// The three reads at once. The files are Archivos' own read (files.ts),
// which opening the page already starts (service warmFiles): one read for
// both. Without them the page still opens.
export async function readPrDoc(entry: RepoEntry, number: number): Promise<Discussion> {
  const repo = await codeOf(entry.productRepo);
  const ref = repo.change(number);
  const [change, talk, files] = await Promise.all([
    repo.code.getChange(ref),
    repo.code.discussion(ref),
    prFiles(entry, number).then(
      (read) => (read.error ? null : read.files.map((f) => f.path)),
      () => null,
    ),
  ]);

  // Its checks and its state, in the sidebar and in what its merge waits for.
  await noteChange(entry, change).catch((error: unknown) => log.error(`tablero: no se pudo poner al día ${entry.productRepo}#${number} en la lista`, error));

  return { ...prDocOf(change, talk, files), mainBranch: rootBranchOf(entry) };
}
