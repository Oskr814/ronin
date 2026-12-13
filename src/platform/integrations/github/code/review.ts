import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type {
  ChangeComment,
  ChangeDiscussion,
  DiffLines,
  DiffSide,
  DiffSpot,
  DiffThread,
  ReviewInput,
  ReviewVerdict,
  SubmittedReview,
  SubmittedReviewState,
} from '@platform/integrations/contract/code-review.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubClient } from '../client.js';
import { identityOf } from '../code-nodes.js';
import type { Repo } from '../shared.js';
import { idOf, partRef, REVIEW, REVIEW_COMMENT, THREAD, type GithubCodeCore } from './core.js';
import { ADD_THREAD_REPLY, CHANGE_THREADS, RESOLVE_THREAD, UNRESOLVE_THREAD, type Connection, type ThreadNode } from './queries.js';

// A pull request's conversation and its reviews (#970,
// contract/code-review.ts): read with the connection's credential, written
// as a person (their own token) or as the connection.

const EVENTS: Record<ReviewVerdict, string> = { approve: 'APPROVE', request_changes: 'REQUEST_CHANGES', comment: 'COMMENT' };

const STATES: Record<string, SubmittedReviewState> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
};

// The counts of a REST comment's `reactions`, without its total and url.
const REACTIONS = ['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes'];

// GraphQL's reaction names, as REST and the contract write them.
const REACTION_OF: Record<string, string> = {
  THUMBS_UP: '+1',
  THUMBS_DOWN: '-1',
  LAUGH: 'laugh',
  CONFUSED: 'confused',
  HEART: 'heart',
  HOORAY: 'hooray',
  ROCKET: 'rocket',
  EYES: 'eyes',
};

export const sideOf = (side: DiffSide) => (side === 'base' ? 'LEFT' : 'RIGHT');

export const sideFrom = (side: 'LEFT' | 'RIGHT'): DiffSide => (side === 'LEFT' ? 'base' : 'head');

interface RestComment {
  id: number;
  body: string | null;
  html_url: string;
  created_at: string;
  user: { id: number; login: string } | null;
  reactions?: Record<string, number | string>;
}

interface RestReview {
  id: number;
  body: string | null;
  state: string;
  commit_id: string | null;
  submitted_at?: string | null;
  html_url: string;
  user: { id: number; login: string } | null;
}

const userOf = (user: { id: number; login: string } | null): IdentityRef | null => (user ? { id: String(user.id), login: user.login } : null);

function counts(reactions: RestComment['reactions']): Record<string, number> {
  return Object.fromEntries(REACTIONS.flatMap((r) => (typeof reactions?.[r] === 'number' && reactions[r] > 0 ? [[r, reactions[r]]] : [])));
}

export function threadComment(core: GithubCodeCore, c: ThreadNode['comments']['nodes'][number]): ChangeComment {
  return {
    ref: partRef(core, 'comment', `${REVIEW_COMMENT}${c.databaseId}`, c.url),
    author: identityOf(c.author),
    body: c.body,
    createdAt: new Date(c.createdAt),
    url: c.url,
    reactions: Object.fromEntries(
      (c.reactionGroups ?? []).flatMap((g) => (g.reactors.totalCount > 0 && REACTION_OF[g.content] ? [[REACTION_OF[g.content]!, g.reactors.totalCount]] : [])),
    ),
  };
}

// Every thread of the pull request, by pages, as `client` sees them.
export async function threadNodes(client: GithubClient, repo: Repo, number: number): Promise<ThreadNode[]> {
  const nodes: ThreadNode[] = [];
  let after: string | null = null;

  do {
    const data: { repository: { pullRequest: { reviewThreads: Connection<ThreadNode> } | null } | null } = await client.graphql(CHANGE_THREADS, {
      owner: repo.owner,
      name: repo.name,
      number,
      after,
    });
    const page = data?.repository?.pullRequest?.reviewThreads;
    if (!page) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${repo.fullName}#${number}`);

    nodes.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);

  return nodes;
}

function threadOf(core: GithubCodeCore, t: ThreadNode): DiffThread | null {
  const sent = t.comments.nodes.filter((c) => c.state !== 'PENDING');
  if (sent.length === 0) return null;

  return {
    ref: partRef(core, 'thread', `${THREAD}${t.id}`, sent[0]!.url),
    path: t.path,
    subject: t.subjectType === 'FILE' ? 'file' : 'line',
    side: sideFrom(t.diffSide),
    line: t.line,
    startLine: t.startLine,
    originalLine: t.originalLine,
    resolved: t.isResolved,
    outdated: t.isOutdated,
    url: sent[0]!.url,
    comments: sent.map((c) => threadComment(core, c)),
  };
}

export async function discussion(core: GithubCodeCore, ref: ExternalRef): Promise<ChangeDiscussion> {
  const { repo, number } = core.parseRef(ref);
  const base = `/repos/${repo.fullName}`;
  const [comments, reviews, threads] = await Promise.all([
    core.client.paginate<RestComment>(`${base}/issues/${number}/comments`),
    core.client.paginate<RestReview>(`${base}/pulls/${number}/reviews`),
    threadNodes(core.client, repo, number),
  ]);

  return {
    comments: comments.map((c) => ({
      ref: partRef(core, 'comment', String(c.id), c.html_url),
      author: userOf(c.user),
      body: c.body ?? '',
      createdAt: new Date(c.created_at),
      url: c.html_url,
      reactions: counts(c.reactions),
    })),
    reviews: reviews.flatMap((r): SubmittedReview[] => {
      const state = STATES[r.state];
      if (!state || !r.submitted_at) return [];

      return [
        {
          ref: partRef(core, 'review', `${REVIEW}${r.id}`, r.html_url),
          author: userOf(r.user),
          state,
          body: r.body ?? '',
          at: new Date(r.submitted_at),
          commitSha: r.commit_id ?? '',
          url: r.html_url,
        },
      ];
    }),
    threads: threads.flatMap((t) => threadOf(core, t) ?? []),
  };
}

// Only the threads: one paged read, without the conversation and the reviews.
export async function threads(core: GithubCodeCore, ref: ExternalRef): Promise<DiffThread[]> {
  const { repo, number } = core.parseRef(ref);

  return (await threadNodes(core.client, repo, number)).flatMap((t) => threadOf(core, t) ?? []);
}

// A comment on the diff is in a thread; one of the conversation isn't.
export async function threadOfComment(core: GithubCodeCore, ref: ExternalRef, comment: ExternalRef): Promise<DiffThread | null> {
  const id = commentNumber(core, comment);
  if (id === null || !idOf(core, comment, 'comment', REVIEW_COMMENT)) return null;

  return (await threads(core, ref)).find((t) => t.comments.some((c) => c.ref.id === `${REVIEW_COMMENT}${id}`)) ?? null;
}

// GitHub's ids are its own across repos: the project isn't in the ref.
export function commentRef(core: GithubCodeCore, _project: ProjectRef, number: number, onDiff = false): ExternalRef {
  return partRef(core, 'comment', onDiff ? `${REVIEW_COMMENT}${number}` : String(number));
}

export function commentNumber(core: GithubCodeCore, comment: ExternalRef): number | null {
  if (comment.connectionId !== core.connectionId || comment.kind !== 'comment') return null;

  const id = comment.id.startsWith(REVIEW_COMMENT) ? comment.id.slice(REVIEW_COMMENT.length) : comment.id;

  return /^\d+$/.test(id) ? Number(id) : null;
}

export function linesOf(lines: DiffLines): Record<string, unknown> {
  const side = sideOf(lines.side);
  const range = lines.startLine !== undefined && lines.startLine !== lines.line;

  return { line: lines.line, side, ...(range ? { start_line: lines.startLine, start_side: side } : {}) };
}

export async function commentAs(core: GithubCodeCore, ref: ExternalRef, as: IdentityRef, body: string, spot?: DiffSpot): Promise<ExternalRef> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const base = `/repos/${repo.fullName}`;

  if (!spot) {
    const { data } = await client.rest<RestComment>('POST', `${base}/issues/${number}/comments`, { body });

    return partRef(core, 'comment', String(data.id), data.html_url);
  }

  const commitSha = spot.commitSha ?? (await core.restPull(client, repo, number)).head.sha;
  const where = spot.lines ? linesOf(spot.lines) : { subject_type: 'file' };
  const { data } = await client.rest<RestComment>('POST', `${base}/pulls/${number}/comments`, { body, commit_id: commitSha, path: spot.path, ...where });

  return partRef(core, 'comment', `${REVIEW_COMMENT}${data.id}`, data.html_url);
}

export function threadIdOf(core: GithubCodeCore, thread: ExternalRef): string {
  const id = idOf(core, thread, 'thread', THREAD);
  if (!id) throw new IntegrationError('not_found', `GitHub: ${thread.kind} ${thread.id} no es un hilo de la conexión ${core.connectionId}`);

  return id;
}

export async function reply(core: GithubCodeCore, ref: ExternalRef, thread: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef> {
  core.parseRef(ref);
  const id = threadIdOf(core, thread);
  const client = await core.clientOf(as);
  const data = await client.graphql<{ addPullRequestReviewThreadReply: { comment: { databaseId: number; url: string } } }>(ADD_THREAD_REPLY, {
    thread: id,
    body,
    review: null,
  });
  const comment = data.addPullRequestReviewThreadReply.comment;

  return partRef(core, 'comment', `${REVIEW_COMMENT}${comment.databaseId}`, comment.url);
}

export async function resolveThread(core: GithubCodeCore, ref: ExternalRef, thread: ExternalRef, resolved: boolean, as: IdentityRef | null): Promise<void> {
  core.parseRef(ref);
  const id = threadIdOf(core, thread);
  const client = await core.clientOf(as);

  await client.graphql(resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD, { id });
}

export async function review(core: GithubCodeCore, ref: ExternalRef, input: ReviewInput, as: IdentityRef | null): Promise<ExternalRef> {
  const { repo, number } = core.parseRef(ref);
  if (input.verdict !== 'comment') core.mustBePerson(as, 'aprobar o pedir cambios');

  const client = await core.clientOf(as);
  const pull = await core.restPull(client, repo, number);
  if (pull.state !== 'open') throw new IntegrationError('conflict', `${ref.id} no está abierto`);

  const { data } = await client.rest<RestReview>('POST', `/repos/${repo.fullName}/pulls/${number}/reviews`, {
    commit_id: input.commitSha ?? pull.head.sha,
    event: EVENTS[input.verdict],
    body: input.body,
    comments: (input.comments ?? []).map((c) => ({ path: c.path, body: c.body, ...linesOf(c.lines) })),
  });

  return partRef(core, 'review', `${REVIEW}${data.id}`, data.html_url);
}

export async function closeChange(core: GithubCodeCore, ref: ExternalRef, as: IdentityRef | null): Promise<void> {
  const { repo, number } = core.parseRef(ref);
  const client = await core.clientOf(as);
  const pull = await core.restPull(client, repo, number);
  if (pull.merged) throw new IntegrationError('conflict', `${ref.id} ya está mergeado`);
  if (pull.state === 'closed') return;

  await client.rest('PATCH', `/repos/${repo.fullName}/pulls/${number}`, { state: 'closed' });
}
