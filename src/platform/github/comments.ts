import { sameLogin } from './login.js';
import { activeRepo } from '../agents/repo-context.js';
import { memoized } from './run-memo.js';
import { parseRepo } from './rest.js';
import { ghApi, ghApiPages, signed } from './gh-call.js';

// Where a comment lives: the PR's or issue's conversation, a thread on the
// diff, or the text a review was submitted with (#351). Each has its own id
// space on GitHub.
export type CommentKind = 'issue' | 'review' | 'review-body' | 'command';

export interface Comment {
  id: number;
  kind: CommentKind;
  body: string;
  reactionsEyes: number;
  authorLogin: string;
  createdAt?: string;
  // Inline review comments only: the thread the comment lives in, so a
  // mention like "@ronin arreglá esto" in a reply can be understood without
  // the agent rediscovering what "esto" points at.
  thread?: CommentThread;
}

export interface CommentThread {
  path: string;
  // null when the thread is outdated (its line no longer exists in the diff).
  line: number | null;
  diffHunk: string;
  // Every published comment in the thread, oldest first, including the one
  // this thread is attached to.
  comments: Array<{ id: number; authorLogin: string; body: string }>;
}

export interface RawApiComment {
  id: number;
  body: string;
  created_at?: string;
  reactions: { eyes: number };
  pull_request_review_id?: number | null;
  user: { login: string } | null;
  path?: string;
  line?: number | null;
  diff_hunk?: string;
  in_reply_to_id?: number;
  html_url?: string;
}

// Null for a review's own text: GitHub has no reactions on a review.
function reactionsPath(kind: CommentKind): string | null {
  if (kind === 'review-body') return null;
  return kind === 'issue' ? 'issues/comments' : 'pulls/comments';
}

// per_page=100 (the API default is 30): comments come back oldest-first, so
// on a busy PR the newest ones — where a fresh mention lives — would fall on
// a page never fetched, silently. 100 is the API maximum.
export async function listIssueComments(prNumber: number): Promise<Comment[]> {
  const stdout = await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${prNumber}/comments?per_page=100`]);
  return (JSON.parse(stdout) as RawApiComment[]).map(issueCommentOf);
}

export interface RawReview {
  id: number;
  state: string;
  body?: string | null;
  user?: { login: string } | null;
  submitted_at?: string;
}

interface RawReviewWithCommit {
  login: string;
  state: string;
  commitId: string;
}

// True when some reviewer's standing review (their latest APPROVED,
// CHANGES_REQUESTED or DISMISSED one, which is what GitHub's reviewDecision
// counts) asks for changes on `headSha` itself. A CHANGES_REQUESTED review on
// an older commit means ronin already pushed after it (fix-review, or the
// mention flow answering that same review's inline comments) and GitHub keeps
// the decision until the reviewer re-reviews — firing fix-review again only
// finds nothing to change and burns attempts. Discovered live on
// northwind/shoppingcart#802.
export function changesRequestedOn(reviews: RawReviewWithCommit[], headSha: string): boolean {
  const standing = new Map<string, RawReviewWithCommit>();
  for (const review of reviews) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    standing.set(review.login, review);
  }
  return [...standing.values()].some((r) => r.state === 'CHANGES_REQUESTED' && r.commitId === headSha);
}

export async function changesRequestedOnHead(prNumber: number): Promise<boolean> {
  const [pr, rawReviews] = await Promise.all([
    ghApi(['api', `repos/${activeRepo().productRepo}/pulls/${prNumber}`]).then((out) => JSON.parse(out) as { head: { sha: string } }),
    ghApiPages<{ user: { login: string } | null; state: string; commit_id: string }>(
      `repos/${activeRepo().productRepo}/pulls/${prNumber}/reviews?per_page=100`,
    ),
  ]);
  const reviews: RawReviewWithCommit[] = rawReviews.map((r) => ({ login: r.user?.login ?? '', state: r.state, commitId: r.commit_id }));
  return changesRequestedOn(reviews, pr.head.sha);
}

// Excluye comentarios que pertenecen a una review todavía en borrador
// (PENDING, no enviada) — no son un pedido real hasta que su autor la
// publica. Ver docs/superpowers/specs/2026-07-28-mention-review-design.md.
// Trae también el texto con que se envió cada review, como un comentario más
// de tipo 'review-body' (#351): una mención ahí cuenta igual que en la
// conversación del PR.
export async function listReviewComments(prNumber: number): Promise<Comment[]> {
  const [commentsStdout, reviewsStdout] = await Promise.all([
    ghApi(['api', `repos/${activeRepo().productRepo}/pulls/${prNumber}/comments?per_page=100`]),
    ghApi(['api', `repos/${activeRepo().productRepo}/pulls/${prNumber}/reviews?per_page=100`]),
  ]);
  return reviewCommentsFrom(JSON.parse(commentsStdout) as RawApiComment[], JSON.parse(reviewsStdout) as RawReview[]);
}

// A PR's inline comments, without the ones of a review still pending, and
// the text each review was sent with.
function reviewCommentsFrom(rawComments: RawApiComment[], rawReviews: RawReview[]): Comment[] {
  const pendingReviewIds = new Set(rawReviews.filter((r) => r.state === 'PENDING').map((r) => r.id));
  const published = rawComments.filter((c) => !(c.pull_request_review_id != null && pendingReviewIds.has(c.pull_request_review_id)));
  const inline = published.map((c) => ({
    id: c.id,
    kind: 'review' as const,
    body: c.body,
    reactionsEyes: c.reactions.eyes,
    authorLogin: c.user?.login ?? '',
    createdAt: c.created_at,
    thread: threadOf(c, published),
  }));
  return [...inline, ...reviewBodyComments(rawReviews)];
}

// ---------- the repo's recent comments, for the mentions of a run (#370)

// How far back a tick's run looks for mentions: the comments updated in
// these last days. Far longer than a tick, so a few ticks that failed in a
// row still find a mention; one already handled is skipped anyway
// (processed-comments.ts). The same window as the commands on issues
// (spike.ts).
export const RECENT_COMMENTS_MS = 3 * 24 * 60 * 60 * 1000;

interface RepoComment extends RawApiComment {
  issue_url?: string;
  pull_request_url?: string;
}

// The repo's conversation comments (of issues and PRs) or inline review
// comments updated in the last days, all of them in a few pages: what used
// to be two calls per PR and one per issue. Read once in a tick's run and
// shared (run-memo.ts).
function readRecentComments(kind: 'issues' | 'pulls'): Promise<RepoComment[]> {
  return memoized(`recent-comments-${kind}`, async () => {
    const since = new Date(Date.now() - RECENT_COMMENTS_MS).toISOString();
    return ghApiPages<RepoComment>(`repos/${activeRepo().productRepo}/${kind}/comments?since=${since}&per_page=100`);
  });
}

const issueCommentOf = (c: RawApiComment): Comment => ({
  id: c.id,
  kind: 'issue',
  body: c.body,
  reactionsEyes: c.reactions.eyes,
  authorLogin: c.user?.login ?? '',
  createdAt: c.created_at,
});

// The conversation comments of an issue or a PR updated in the last days.
export async function listRecentIssueComments(number: number): Promise<Comment[]> {
  return (await readRecentComments('issues')).filter((c) => c.issue_url?.endsWith(`/issues/${number}`)).map(issueCommentOf);
}

const OPEN_PR_REVIEWS_QUERY = `
query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 50, after: $after) {
      nodes { number reviews(last: 100) { nodes { databaseId state body submittedAt author { login } } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export interface GraphqlReview {
  databaseId: number | null;
  state: string;
  body: string | null;
  submittedAt: string | null;
  author: { login: string } | null;
}

// A review as GraphQL brings it, as the REST /reviews would have: what
// reviewCommentsFrom reads. databaseId is the REST id, the one its comments'
// pull_request_review_id and processed-comments.ts know it by.
export function rawReviewOf(review: GraphqlReview): RawReview | null {
  if (review.databaseId === null) return null;
  return {
    id: review.databaseId,
    state: review.state,
    body: review.body,
    user: review.author,
    ...(review.submittedAt ? { submitted_at: review.submittedAt } : {}),
  };
}

// The reviews of every open PR, in one query for the whole repo: what used
// to be one call per PR in each tick (#370). Read once in a tick's run and
// shared, like the recent comments.
function readOpenPrReviews(): Promise<Map<number, RawReview[]>> {
  return memoized('open-pr-reviews', async () => {
    const { owner, name: repo } = parseRepo(activeRepo().productRepo);
    type Raw = {
      data: {
        repository: {
          pullRequests: { nodes: Array<{ number: number; reviews: { nodes: GraphqlReview[] } }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
        };
      };
    };
    const reviews = new Map<number, RawReview[]>();
    let after: string | null = null;
    do {
      const raw = JSON.parse(
        await ghApi([
          'api',
          'graphql',
          '-f',
          `query=${OPEN_PR_REVIEWS_QUERY}`,
          '-f',
          `owner=${owner}`,
          '-f',
          `repo=${repo}`,
          ...(after ? ['-f', `after=${after}`] : []),
        ]),
      ) as Raw;
      const page = raw.data.repository.pullRequests;
      for (const pr of page.nodes)
        reviews.set(
          pr.number,
          pr.reviews.nodes.flatMap((r) => rawReviewOf(r) ?? []),
        );
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    return reviews;
  });
}

// One PR's reviews: from the read of every open PR's, or, for one that
// wasn't open when it was read, its own.
async function reviewsOfPr(prNumber: number): Promise<RawReview[]> {
  const known = (await readOpenPrReviews()).get(prNumber);
  if (known) return known;
  return JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/pulls/${prNumber}/reviews?per_page=100`])) as RawReview[];
}

// Where a PR's mentions can be, from the last days: its conversation
// comments and inline ones from the repo's recent comments, and the texts
// of its reviews, from the read of every open PR's. An inline comment's
// thread is built from what came, so it may lack its start: whoever answers
// it reads the PR's own (findUnprocessedMentions).
export async function listRecentPrComments(prNumber: number): Promise<Comment[]> {
  const [issues, pulls, reviews] = await Promise.all([listRecentIssueComments(prNumber), readRecentComments('pulls'), reviewsOfPr(prNumber)]);
  const inline = pulls.filter((c) => c.pull_request_url?.endsWith(`/pulls/${prNumber}`));
  return [...issues, ...reviewCommentsFrom(inline, reviews)];
}

// From when a review's own text is read for mentions (#351). Before it, none
// was, and none was recorded as done: without the cutoff every old review
// mentioning ronin on an open PR would come back as a fresh request.
export const REVIEW_BODY_MENTIONS_SINCE = '2026-10-22T18:00:00Z';

// The text each submitted review was sent with, as a comment of its own.
// A pending review isn't a request until its author submits it, and one sent
// with no text has nothing to read.
export function reviewBodyComments(reviews: RawReview[]): Comment[] {
  return reviews
    .filter((r) => r.state !== 'PENDING' && r.body && r.submitted_at && r.submitted_at >= REVIEW_BODY_MENTIONS_SINCE)
    .map((r) => ({
      id: r.id,
      kind: 'review-body' as const,
      body: r.body ?? '',
      reactionsEyes: 0,
      authorLogin: r.user?.login ?? '',
      createdAt: r.submitted_at,
    }));
}

// GitHub replies always point at the thread's first comment (in_reply_to_id
// is never a reply's own id), so grouping by that root rebuilds the thread.
// The root itself carries path/line/diff_hunk for the whole thread.
export function threadOf(comment: RawApiComment, all: RawApiComment[]): CommentThread {
  const rootId = comment.in_reply_to_id ?? comment.id;
  const root = all.find((c) => c.id === rootId) ?? comment;
  const comments = all
    .filter((c) => c.id === rootId || c.in_reply_to_id === rootId)
    .sort((a, b) => a.id - b.id)
    .map((c) => ({ id: c.id, authorLogin: c.user?.login ?? '', body: c.body }));
  return { path: root.path ?? comment.path ?? '', line: root.line ?? null, diffHunk: root.diff_hunk ?? comment.diff_hunk ?? '', comments };
}

// Whether ronin put its 👀 on the comment before `before` (ISO) — back when
// that 👀 meant "done", not "got it" (see processed-comments.ts).
export async function botReactedBefore(commentId: number, kind: CommentKind, botLogin: string, before: string): Promise<boolean> {
  const path = reactionsPath(kind);
  if (!path) return false;
  const stdout = await ghApi(['api', `repos/${activeRepo().productRepo}/${path}/${commentId}/reactions?content=eyes&per_page=100`]);
  const raw = JSON.parse(stdout) as Array<{ user: { login: string }; created_at: string }>;
  return raw.some((r) => sameLogin(r.user.login, botLogin) && r.created_at < before);
}

// The "got it" 👀 the webhook server puts on a mention the moment it
// arrives, before anything is processed (apps/api/webhooks/github.ts). Whether it's
// done is tracked apart (processed-comments.ts). Takes the repo itself: the
// server isn't inside withActiveRepo.
export async function addAckReaction(repo: string, commentId: number, kind: CommentKind): Promise<void> {
  const path = reactionsPath(kind);
  if (!path) return;
  await ghApi(['api', `repos/${repo}/${path}/${commentId}/reactions`, '-f', 'content=eyes']);
}

export async function addReaction(commentId: number, kind: CommentKind, content: 'eyes'): Promise<void> {
  const path = reactionsPath(kind);
  if (!path) return;
  await ghApi(['api', `repos/${activeRepo().productRepo}/${path}/${commentId}/reactions`, '-f', `content=${content}`]);
}

// Replies where the comment was left: inside its own thread for an inline
// review comment, or as a new general comment otherwise (a review's own text
// has no thread to reply in). `number` is the PR
// or issue the comment belongs to — issues/{n}/comments works for both,
// since a PR is an issue under the hood.
export async function replyToComment(number: number, comment: Pick<Comment, 'id' | 'kind'>, body: string): Promise<void> {
  const path =
    comment.kind === 'review'
      ? `repos/${activeRepo().productRepo}/pulls/${number}/comments/${comment.id}/replies`
      : `repos/${activeRepo().productRepo}/issues/${number}/comments`;
  await ghApi(['api', path, '-f', `body=${signed(body)}`]);
}

// A general comment on an issue or PR, as ronin, returning it: what a
// dashboard action (#85) leaves as the record of who asked for what, and the
// comment its worker then answers.
export async function postIssueComment(number: number, body: string): Promise<{ id: number; url: string }> {
  const created = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${number}/comments`, '-f', `body=${signed(body)}`])) as {
    id: number;
    html_url: string;
  };
  return { id: created.id, url: created.html_url };
}

// REST, not `gh pr edit --body-file`: `gh pr edit` fails on this org with a
// GraphQL error from a deprecated Projects (classic) field it queries
// internally — see the note on setPrState.
export async function setPullRequestBody(prNumber: number, body: string): Promise<void> {
  await ghApi(['api', '-X', 'PATCH', `repos/${activeRepo().productRepo}/pulls/${prNumber}`, '-f', `body=${signed(body)}`]);
}
