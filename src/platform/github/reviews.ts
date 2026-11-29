import { sameLogin } from './login.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeRepo } from '../agents/repo-context.js';
import { log } from '../logger.js';
import { parseRepo } from './rest.js';
import type { RawApiComment } from './comments.js';
import { gh, ghApi, ghApiPages, signed } from './gh-call.js';

const REVIEW_THREADS_PAGE_SIZE = 100;

// Comments fetched per thread: the opening comment plus the replies the
// external review reads as history (a human's reason for dismissing it).
const THREAD_COMMENTS_PAGE_SIZE = 20;

const REVIEW_THREADS_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: ${REVIEW_THREADS_PAGE_SIZE}) {
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: ${THREAD_COMMENTS_PAGE_SIZE}) {
            nodes {
              databaseId
              author { login }
              body
              url
              reactionGroups { content reactors { totalCount } }
            }
          }
        }
      }
    }
  }
}`;

interface RawThreadComment {
  databaseId?: number;
  author: { login: string } | null;
  body: string;
  url?: string;
  reactionGroups?: Array<{ content: string; reactors: { totalCount: number } }>;
}

interface RawReviewThreadsResponse {
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          nodes: Array<{
            id: string;
            isResolved: boolean;
            isOutdated?: boolean;
            path?: string | null;
            line?: number | null;
            originalLine?: number | null;
            comments: { nodes: RawThreadComment[] };
          }>;
        };
      };
    };
  };
}

export interface ReviewThread {
  id: string;
  // The REST id of the thread's first comment: what a reply goes to, and
  // how an agent names the thread to ronin's actions (#257).
  commentId?: number;
  body: string;
  // Link to the thread's first comment — used by the external review's
  // closing message to list what is still open.
  url?: string;
}

// A thread the bot opened, open or resolved, with what the external review
// needs to avoid re-raising it or contradicting it: where it is now, what
// people answered and how they reacted to it.
export interface BotThread extends ReviewThread {
  isResolved: boolean;
  isOutdated: boolean;
  path: string | null;
  // The line on the current head; null once the code under it changed.
  line: number | null;
  originalLine: number | null;
  replies: Array<{ authorLogin: string; body: string }>;
  thumbsUp: number;
  thumbsDown: number;
}

interface FetchedThread extends BotThread {
  authorLogin: string | null;
}

function reactionCount(comment: RawThreadComment, content: string): number {
  return comment.reactionGroups?.find((g) => g.content === content)?.reactors.totalCount ?? 0;
}

// Every review thread on the PR, open and resolved, unfiltered by author —
// each caller applies its own filters. GraphQL (not REST) because REST has
// no resolved/unresolved field on review comments — see
// docs/superpowers/specs/2026-08-20-external-pr-review-design.md.
async function fetchReviewThreads(prNumber: number): Promise<FetchedThread[]> {
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  const stdout = await ghApi([
    'api',
    'graphql',
    '-f',
    `query=${REVIEW_THREADS_QUERY}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `repo=${repo}`,
    '-F',
    `number=${prNumber}`,
  ]);
  const parsed = JSON.parse(stdout) as RawReviewThreadsResponse;
  const nodes = parsed.data.repository.pullRequest.reviewThreads.nodes;
  // The query asks for `first: 100` with no cursor follow-up — a PR past
  // that many threads silently loses the tail, which would look like the bot
  // "forgetting" its own older open threads. Not paginated (a PR with 100+
  // threads is pathological), but at least visible in the log instead of
  // silent — same treatment as PR_LIST_LIMIT above.
  if (nodes.length === REVIEW_THREADS_PAGE_SIZE) {
    log.error(`fetchReviewThreads: pull request #${prNumber} alcanzó el límite de ${REVIEW_THREADS_PAGE_SIZE} threads — puede haber threads no traídos`);
  }
  return nodes
    .filter((t) => t.comments.nodes[0] != null)
    .map((t) => {
      const [first, ...rest] = t.comments.nodes;
      return {
        id: t.id,
        ...(first.databaseId ? { commentId: first.databaseId } : {}),
        body: first.body,
        url: first.url,
        authorLogin: first.author?.login ?? null,
        isResolved: t.isResolved,
        isOutdated: t.isOutdated ?? false,
        path: t.path ?? null,
        line: t.line ?? null,
        originalLine: t.originalLine ?? null,
        replies: rest.map((c) => ({ authorLogin: c.author?.login ?? '', body: c.body })),
        thumbsUp: reactionCount(first, 'THUMBS_UP'),
        thumbsDown: reactionCount(first, 'THUMBS_DOWN'),
      };
    });
}

async function fetchOpenReviewThreads(prNumber: number): Promise<FetchedThread[]> {
  return (await fetchReviewThreads(prNumber)).filter((t) => !t.isResolved);
}

// Every thread the bot opened, open and resolved — the external review's
// history of its own findings on this PR.
export async function listBotReviewThreads(prNumber: number, botLogin: string): Promise<BotThread[]> {
  const threads = await fetchReviewThreads(prNumber);
  return threads.filter((t) => sameLogin(t.authorLogin, botLogin)).map(({ authorLogin: _author, ...thread }) => thread);
}

// Only threads ronin itself opened (first comment's author == botLogin) and
// still unresolved — a human's own thread, or one already resolved, is never
// something this bot should touch.
export async function listBotOpenReviewThreads(prNumber: number, botLogin: string): Promise<ReviewThread[]> {
  const threads = await fetchOpenReviewThreads(prNumber);
  return threads.filter((t) => sameLogin(t.authorLogin, botLogin)).map((t) => ({ id: t.id, body: t.body, url: t.url }));
}

// Inverse of listBotOpenReviewThreads: every unresolved thread ronin did NOT
// open (opened by a human, Copilot, or another bot) — the candidate set for
// the /fix-comments command. A thread a human already resolved manually is
// exactly how they opt a finding out of being auto-fixed, so this never
// looks at resolved threads at all.
export async function listExternalOpenReviewThreads(prNumber: number, botLogin: string): Promise<ReviewThread[]> {
  const threads = await fetchOpenReviewThreads(prNumber);
  return threads
    .filter((t) => !sameLogin(t.authorLogin, botLogin))
    .map((t) => ({ id: t.id, ...(t.commentId ? { commentId: t.commentId } : {}), body: t.body }));
}

// Every unresolved thread regardless of who opened it — used by
// fix-comments-external, where the human triggering it is trusted to decide
// this PR's own bot-authored findings (e.g. from an earlier automatic
// external-review pass) are fair game too, not just Copilot/human ones. See
// docs/superpowers/specs/2026-08-22-trusted-external-fix-comments-design.md.
export async function listAllOpenReviewThreads(prNumber: number): Promise<ReviewThread[]> {
  const threads = await fetchOpenReviewThreads(prNumber);
  return threads.map((t) => ({ id: t.id, ...(t.commentId ? { commentId: t.commentId } : {}), body: t.body }));
}

// The SHA the external review last reviewed, as ronin itself recorded it in
// the body of the review (renderReviewMarker). Only reviews carrying that
// marker count: the bot's replies to inline comments (/fix-comments,
// mentions) create review objects too, with whatever commit was current then.
const REVIEW_MARKER_SHA_RE = /<!-- ronin:review v=2 sha=([0-9a-f]{7,40})\b/;

export interface RawReviewForMarker {
  login: string | null;
  body: string | null;
  submittedAt: string | null;
}

export function lastMarkedReviewSha(reviews: RawReviewForMarker[], botLogin: string): string | undefined {
  let latest: { sha: string; at: string } | undefined;
  for (const review of reviews) {
    if (!sameLogin(review.login, botLogin) || !review.body || !review.submittedAt) continue;
    const sha = REVIEW_MARKER_SHA_RE.exec(review.body)?.[1];
    if (sha && (!latest || review.submittedAt > latest.at)) latest = { sha, at: review.submittedAt };
  }
  return latest?.sha;
}

export async function getLastReviewedShaFromGitHub(prNumber: number, botLogin: string): Promise<string | undefined> {
  const raw = await ghApiPages<{ user: { login: string } | null; body: string | null; submitted_at?: string | null }>(
    `repos/${activeRepo().productRepo}/pulls/${prNumber}/reviews?per_page=100`,
  );
  const reviews: RawReviewForMarker[] = raw.map((r) => ({ login: r.user?.login ?? null, body: r.body, submittedAt: r.submitted_at ?? null }));
  return lastMarkedReviewSha(reviews, botLogin);
}

export interface ReviewCommentInput {
  path: string;
  line: number;
  startLine?: number;
  body: string;
}

// A review with inline comments needs a JSON array body, which `gh api -f`
// can't express — the payload goes through --input from a temp file instead.
// `event` is hardcoded on purpose and has no parameter: a bot review never
// gates the merge (docs/superpowers/specs/2026-08-20-external-pr-review-design.md,
// "Nunca APPROVE ni REQUEST_CHANGES"). `commit_id` pins the review to the
// exact commit that was reviewed; the "last reviewed SHA" is read back from
// the review marker in the body instead (getLastReviewedShaFromGitHub).
export async function postReview(prNumber: number, review: { commitId: string; body: string; comments: ReviewCommentInput[] }): Promise<void> {
  const payload = {
    commit_id: review.commitId,
    event: 'COMMENT',
    body: signed(review.body),
    comments: review.comments.map((c) => ({
      path: c.path,
      line: c.line,
      side: 'RIGHT',
      ...(c.startLine != null && c.startLine < c.line ? { start_line: c.startLine, start_side: 'RIGHT' } : {}),
      body: signed(c.body),
    })),
  };
  const dir = await mkdtemp(join(tmpdir(), 'ronin-review-'));
  const file = join(dir, 'review.json');
  try {
    await writeFile(file, JSON.stringify(payload));
    await ghApi(['api', '--method', 'POST', `repos/${activeRepo().productRepo}/pulls/${prNumber}/reviews`, '--input', file]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function resolveReviewThread(threadId: string): Promise<void> {
  await ghApi(['api', 'graphql', '-f', 'query=mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }', '-f', `id=${threadId}`]);
}

export type ReviewStatusState = 'pending' | 'success' | 'error';

// GitHub caps a commit status `description` at this many characters and
// silently truncates past it — trim ourselves so the message stays legible.
const STATUS_DESCRIPTION_MAX = 140;

// Posts a commit status (context `ronin/review`) on a PR's head commit so a
// human watching the PR can see in its checks box when ronin is running a
// review and how it finished. Deliberately the Commit Status API, not Check
// Runs: check runs are only writable by a GitHub App, and ronin
// authenticates as a plain user PAT (the `ronin` account) — see
// docs/superpowers/specs. The status is bound to one SHA, so a push after a
// `pending` drops the row until the next tick re-posts it.
//
// Purely informational: a failure to post the status must never disturb the
// review flow that called it, so this swallows its own errors after logging
// rather than throwing. `sha` is passed by callers that already hold the
// head oid (the external-review candidates); the slice flows let it resolve
// the oid itself.
export async function setReviewStatus(
  prNumber: number,
  state: ReviewStatusState,
  description: string,
  opts: { sha?: string; context?: string } = {},
): Promise<void> {
  const context = opts.context ?? 'ronin/review';
  try {
    let headSha = opts.sha;
    if (headSha == null) {
      const stdout = await gh(['pr', 'view', String(prNumber), '--json', 'headRefOid']);
      headSha = (JSON.parse(stdout) as { headRefOid: string }).headRefOid;
    }
    await ghApi([
      'api',
      '--method',
      'POST',
      `repos/${activeRepo().productRepo}/statuses/${headSha}`,
      '-f',
      `state=${state}`,
      '-f',
      `context=${context}`,
      '-f',
      `description=${description.slice(0, STATUS_DESCRIPTION_MAX)}`,
    ]);
  } catch (error) {
    log.error(`setReviewStatus(${prNumber}, ${context}, ${state}) failed`, error);
  }
}

export interface FileReviewComment {
  id: number;
  path: string;
  body: string;
  authorLogin: string;
  reactionsEyes: number;
  createdAt?: string;
  // Replies inside a thread point at its first comment; only first comments
  // carry feedback on a file.
  inReplyToId?: number;
  url?: string;
}

export async function listFileReviewComments(prNumber: number): Promise<FileReviewComment[]> {
  const stdout = await ghApi(['api', `repos/${activeRepo().productRepo}/pulls/${prNumber}/comments?per_page=100`]);
  const raw = JSON.parse(stdout) as Array<RawApiComment & { path: string; in_reply_to_id?: number }>;
  return raw.map((c) => ({
    id: c.id,
    path: c.path,
    body: c.body,
    authorLogin: c.user?.login ?? '',
    reactionsEyes: c.reactions.eyes,
    createdAt: c.created_at,
    ...(c.in_reply_to_id ? { inReplyToId: c.in_reply_to_id } : {}),
    ...(c.html_url ? { url: c.html_url } : {}),
  }));
}
