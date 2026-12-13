import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type {
  DiffSpot,
  PendingReview,
  PendingReviews,
  PendingThread,
  Reaction,
  Reactions,
  ReviewVerdict,
  ViewedFiles,
} from '@platform/integrations/contract/code-review.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubClient } from '../client.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import { repoOf, type Repo } from '../shared.js';
import { idOf, partRef, REVIEW, REVIEW_COMMENT, THREAD, type GithubCodeCore } from './core.js';
import {
  ADD_REVIEW,
  ADD_REVIEW_THREAD,
  ADD_THREAD_REPLY,
  DELETE_REVIEW,
  DELETE_REVIEW_COMMENT,
  MARK_VIEWED,
  PENDING_REVIEW,
  SUBMIT_REVIEW,
  UNMARK_VIEWED,
  UPDATE_REVIEW_COMMENT,
  VIEWED_FILES,
  type Connection,
  type PendingReviewData,
  type ThreadNode,
} from './queries.js';
import { sideFrom, sideOf, threadIdOf } from './review.js';

// What's a person's own on a pull request (#970): their pending review and
// the files they marked as viewed, with their own token; and ronin's
// reactions, with the connection's.

const EVENTS: Record<ReviewVerdict, string> = { approve: 'APPROVE', request_changes: 'REQUEST_CHANGES', comment: 'COMMENT' };

// The person's pending review as GitHub has it: its node id, the pull
// request's, and the threads with their pending comments.
interface Pending {
  pullRequestId: string;
  headSha: string;
  review: { id: string; databaseId: number } | null;
  threads: ThreadNode[];
}

async function readPending(client: GithubClient, repo: Repo, number: number): Promise<Pending> {
  const threads: ThreadNode[] = [];
  let first: NonNullable<NonNullable<PendingReviewData['repository']>['pullRequest']> | null = null;
  let after: string | null = null;

  do {
    const data: PendingReviewData = await client.graphql(PENDING_REVIEW, { owner: repo.owner, name: repo.name, number, after });
    const pull = data?.repository?.pullRequest;
    if (!pull) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${repo.fullName}#${number}`);

    first ??= pull;
    threads.push(...pull.reviewThreads.nodes);
    after = pull.reviewThreads.pageInfo.hasNextPage ? pull.reviewThreads.pageInfo.endCursor : null;
  } while (after);

  const review = first.reviews.nodes.find((r) => r.viewerDidAuthor) ?? null;

  return { pullRequestId: first.id, headSha: first.headRefOid, review, threads };
}

export class GithubPendingReviews implements PendingReviews {
  constructor(private readonly core: GithubCodeCore) {}

  async pendingReview(ref: ExternalRef, as: IdentityRef): Promise<PendingReview | null> {
    const { pending } = await this.read(ref, as);
    if (!pending.review) return null;

    const threads = pending.threads.flatMap((t): PendingThread[] => {
      const mine = t.comments.nodes.filter((c) => c.state === 'PENDING');
      if (mine.length === 0) return [];

      return [
        {
          ref: partRef(this.core, 'thread', `${THREAD}${t.id}`),
          path: t.path,
          subject: t.subjectType === 'FILE' ? 'file' : 'line',
          side: sideFrom(t.diffSide),
          line: t.line,
          startLine: t.startLine,
          originalLine: t.originalLine,
          isNew: mine.length === t.comments.nodes.length,
          comments: mine.map((c) => ({
            ref: partRef(this.core, 'comment', `${REVIEW_COMMENT}${c.databaseId}`, c.url),
            body: c.body,
            createdAt: new Date(c.createdAt),
          })),
        },
      ];
    });

    return { ref: partRef(this.core, 'review', `${REVIEW}${pending.review.databaseId}`), threads };
  }

  async addPendingComment(ref: ExternalRef, as: IdentityRef, spot: DiffSpot, body: string): Promise<ExternalRef> {
    const { client, pending } = await this.read(ref, as);
    const review = await this.start(client, pending, spot.commitSha ?? pending.headSha);
    const lines = spot.lines;
    const where = lines
      ? {
          subjectType: 'LINE',
          line: lines.line,
          side: sideOf(lines.side),
          ...(lines.startLine !== undefined && lines.startLine !== lines.line ? { startLine: lines.startLine, startSide: sideOf(lines.side) } : {}),
        }
      : { subjectType: 'FILE' };
    const data = await client.graphql<{ addPullRequestReviewThread: { thread: { comments: { nodes: Array<{ databaseId: number; url: string }> } } | null } }>(
      ADD_REVIEW_THREAD,
      { input: { pullRequestReviewId: review, path: spot.path, body, ...where } },
    );
    const comment = data.addPullRequestReviewThread.thread?.comments.nodes[0];
    if (!comment) throw new IntegrationError('invalid', `GitHub no dejó comentar ${spot.path} en ${ref.id}`);

    return partRef(this.core, 'comment', `${REVIEW_COMMENT}${comment.databaseId}`, comment.url);
  }

  async addPendingReply(ref: ExternalRef, thread: ExternalRef, as: IdentityRef, body: string): Promise<ExternalRef> {
    const id = threadIdOf(this.core, thread);
    const { client, pending } = await this.read(ref, as);
    const review = await this.start(client, pending, pending.headSha);
    const data = await client.graphql<{ addPullRequestReviewThreadReply: { comment: { databaseId: number; url: string } } }>(ADD_THREAD_REPLY, {
      thread: id,
      body,
      review,
    });
    const comment = data.addPullRequestReviewThreadReply.comment;

    return partRef(this.core, 'comment', `${REVIEW_COMMENT}${comment.databaseId}`, comment.url);
  }

  async editPendingComment(ref: ExternalRef, comment: ExternalRef, as: IdentityRef, body: string): Promise<void> {
    const { client, pending } = await this.read(ref, as);

    await client.graphql(UPDATE_REVIEW_COMMENT, { id: this.nodeOf(pending, comment), body });
  }

  async deletePendingComment(ref: ExternalRef, comment: ExternalRef, as: IdentityRef): Promise<void> {
    const { client, pending } = await this.read(ref, as);

    await client.graphql(DELETE_REVIEW_COMMENT, { id: this.nodeOf(pending, comment) });
  }

  async submitPendingReview(ref: ExternalRef, as: IdentityRef, verdict: ReviewVerdict, body: string): Promise<ExternalRef> {
    if (verdict !== 'comment') this.core.mustBePerson(as, 'aprobar o pedir cambios');

    const { client, pending } = await this.read(ref, as);
    if (!pending.review) throw new IntegrationError('not_found', `${as.login ?? as.id} no tiene una revisión pendiente en ${ref.id}`);

    const data = await client.graphql<{ submitPullRequestReview: { pullRequestReview: { databaseId: number; url: string } } }>(SUBMIT_REVIEW, {
      id: pending.review.id,
      event: EVENTS[verdict],
      body: body || null,
    });
    const sent = data.submitPullRequestReview.pullRequestReview;

    return partRef(this.core, 'review', `${REVIEW}${sent.databaseId}`, sent.url);
  }

  async discardPendingReview(ref: ExternalRef, as: IdentityRef): Promise<void> {
    const { client, pending } = await this.read(ref, as);
    if (!pending.review) return;

    await client.graphql(DELETE_REVIEW, { id: pending.review.id });
  }

  private async read(ref: ExternalRef, as: IdentityRef): Promise<{ client: GithubClient; pending: Pending }> {
    const { repo, number } = this.core.parseRef(ref);
    const client = await this.core.clientOf(as);

    return { client, pending: await readPending(client, repo, number) };
  }

  // The pending review's node id: the one there is, or one started on `commit`.
  private async start(client: GithubClient, pending: Pending, commit: string): Promise<string> {
    if (pending.review) return pending.review.id;

    const data = await client.graphql<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(ADD_REVIEW, {
      pullRequestId: pending.pullRequestId,
      commit,
    });

    return data.addPullRequestReview.pullRequestReview.id;
  }

  // A pending comment's node id, which GitHub's mutations take.
  private nodeOf(pending: Pending, comment: ExternalRef): string {
    const id = idOf(this.core, comment, 'comment', REVIEW_COMMENT);
    const node = pending.threads.flatMap((t) => t.comments.nodes).find((c) => c.state === 'PENDING' && String(c.databaseId) === id);
    if (!node) throw new IntegrationError('not_found', `${comment.id} no está en la revisión pendiente`);

    return node.id;
  }
}

export class GithubViewedFiles implements ViewedFiles {
  constructor(private readonly core: GithubCodeCore) {}

  // GitHub puts one that changed since back as DISMISSED.
  async viewedFiles(ref: ExternalRef, as: IdentityRef): Promise<string[]> {
    const { repo, number } = this.core.parseRef(ref);
    const client = await this.core.clientOf(as);
    const viewed: string[] = [];
    let after: string | null = null;

    do {
      type Data = { repository: { pullRequest: { files: Connection<{ path: string; viewerViewedState: string }> } | null } | null };
      const data: Data = await client.graphql(VIEWED_FILES, { owner: repo.owner, name: repo.name, number, after });
      const files = data?.repository?.pullRequest?.files;
      if (!files) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${ref.id}`);

      viewed.push(...files.nodes.filter((f) => f.viewerViewedState === 'VIEWED').map((f) => f.path));
      after = files.pageInfo.hasNextPage ? files.pageInfo.endCursor : null;
    } while (after);

    return viewed;
  }

  async setFileViewed(ref: ExternalRef, as: IdentityRef, path: string, viewed: boolean): Promise<void> {
    const { repo, number } = this.core.parseRef(ref);
    const client = await this.core.clientOf(as);
    const pull = await this.core.restPull(client, repo, number);

    await client.graphql(viewed ? MARK_VIEWED : UNMARK_VIEWED, { pullRequestId: pull.node_id, path });
  }
}

// A conversation's comment takes them at issues/comments, one on the diff
// at pulls/comments; a review's text has none.
export class GithubReactions implements Reactions {
  constructor(private readonly core: GithubCodeCore) {}

  async react(on: ExternalRef | ProjectRef, comment: ExternalRef, content: string): Promise<void> {
    await this.core.client.rest('POST', this.pathOf(on, comment), { content });
  }

  async reactionsOf(on: ExternalRef | ProjectRef, comment: ExternalRef): Promise<Reaction[]> {
    type Raw = { content: string; created_at: string; user: { id: number; login: string } | null };
    const raw = await this.core.client.paginate<Raw>(this.pathOf(on, comment));

    return raw.flatMap((r) => (r.user ? [{ content: r.content, by: { id: String(r.user.id), login: r.user.login }, at: new Date(r.created_at) }] : []));
  }

  // GitHub finds a comment by its id in the repo: the change isn't needed.
  private pathOf(on: ExternalRef | ProjectRef, comment: ExternalRef): string {
    const repo = 'repo' in on ? repoOf(on.repo) : this.core.parseRef(on).repo;
    const onDiff = idOf(this.core, comment, 'comment', REVIEW_COMMENT);
    const inConversation = comment.connectionId === this.core.connectionId && comment.kind === 'comment' && /^\d+$/.test(comment.id) ? comment.id : null;
    if (onDiff) return `/repos/${repo.fullName}/pulls/comments/${onDiff}/reactions`;
    if (inConversation) return `/repos/${repo.fullName}/issues/comments/${inConversation}/reactions`;

    throw new IntegrationError('unsupported', `GitHub: ${comment.kind} ${comment.id} no lleva reacciones`);
  }
}
