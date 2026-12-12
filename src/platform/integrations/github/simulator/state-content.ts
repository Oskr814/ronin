import { treeDiff } from '@platform/integrations/fakes/diff.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { SimRecords } from './state-records.js';
import {
  SimGraphqlError,
  SimHttpError,
  type SimCommit,
  type SimItem,
  type SimPull,
  type SimRepo,
  type SimReview,
  type SimReviewComment,
  type SimUser,
} from './state-types.js';

// What the simulated GitHub has of a pull request's content and review
// (#970): its files and commits from the trees push leaves, the threads on
// the diff, a person's pending review and the files they marked as viewed,
// and reactions. GithubSimulator (state.ts) adds the checks and the merge.

export type SimPullItem = SimItem & { pull: SimPull };

export type SimReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

const STATE_OF: Record<SimReviewEvent, SimReview['state']> = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' };

export class SimContent extends SimRecords {
  // ── Files and commits ──

  commit(repo: SimRepo, sha: string): SimCommit {
    const commit = repo.commits.get(sha);
    if (!commit) throw new SimHttpError(422, `No commit found for SHA: ${sha}`);

    return commit;
  }

  // What its diff is against: the base's head, or the one it had when it merged.
  baseShaOf(item: SimPullItem): string {
    return item.pull.mergeBase ?? this.repo(item.repo).branches.get(item.pull.base) ?? '';
  }

  pullFiles(item: SimPullItem): ChangedFile[] {
    const repo = this.repo(item.repo);

    return treeDiff(repo.commits.get(this.baseShaOf(item))?.tree ?? new Map(), repo.commits.get(item.pull.headSha)?.tree ?? new Map());
  }

  // From the head back to what the base has, the oldest first.
  pullCommits(item: SimPullItem): SimCommit[] {
    const repo = this.repo(item.repo);
    const base = new Set<string>();
    for (let at: string | null = this.baseShaOf(item); at && !base.has(at); at = repo.commits.get(at)?.parent ?? null) base.add(at);

    const commits: SimCommit[] = [];
    for (let at: string | null = item.pull.headSha; at && !base.has(at); at = repo.commits.get(at)?.parent ?? null) commits.push(this.commit(repo, at));

    return commits.reverse();
  }

  commitFiles(repo: SimRepo, sha: string): ChangedFile[] {
    const commit = this.commit(repo, sha);

    return treeDiff(commit.parent ? (repo.commits.get(commit.parent)?.tree ?? new Map()) : new Map(), commit.tree);
  }

  // The issues its body closes on merge (`Closes #12`, `fixes #3`…), as
  // GitHub's closingIssuesReferences: only the repo's own issues.
  closingIssues(item: SimPullItem): SimItem[] {
    const repo = this.repo(item.repo);
    const numbers = [...item.body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]));

    return [...new Set(numbers)].flatMap((n) => {
      const issue = repo.items.get(n);
      return issue && !issue.pull ? [issue] : [];
    });
  }

  // ── Threads and pending reviews ──

  isPending(item: SimPullItem, comment: SimReviewComment): boolean {
    return comment.reviewId !== null && item.pull.reviews.some((r) => r.id === comment.reviewId && r.state === 'PENDING');
  }

  // A pending comment shows only to its author, as in GitHub.
  visibleTo(item: SimPullItem, comment: SimReviewComment, viewer: SimUser | null): boolean {
    return !this.isPending(item, comment) || comment.user.id === viewer?.id;
  }

  // Each thread's first comment, with the comments `viewer` sees in it.
  threadsOf(item: SimPullItem, viewer: SimUser): Array<{ root: SimReviewComment; comments: SimReviewComment[] }> {
    return item.pull.reviewComments
      .filter((c) => c.inReplyTo === null)
      .map((root) => ({
        root,
        comments: item.pull.reviewComments.filter((c) => (c.id === root.id || c.inReplyTo === root.id) && this.visibleTo(item, c, viewer)),
      }))
      .filter((t) => t.comments.length > 0);
  }

  threadByNodeId(nodeId: string): { item: SimPullItem; root: SimReviewComment } | null {
    for (const repo of this.repos.values()) {
      for (const item of repo.items.values()) {
        const root = item.pull?.reviewComments.find((c) => `PRRT_${c.id}` === nodeId);
        if (root) return { item: item as SimPullItem, root };
      }
    }

    return null;
  }

  reviewCommentByNodeId(nodeId: string): { item: SimPullItem; comment: SimReviewComment } | null {
    for (const repo of this.repos.values()) {
      for (const item of repo.items.values()) {
        const comment = item.pull?.reviewComments.find((c) => c.nodeId === nodeId);
        if (comment) return { item: item as SimPullItem, comment };
      }
    }

    return null;
  }

  reviewByNodeId(nodeId: string): { item: SimPullItem; review: SimReview } | null {
    for (const repo of this.repos.values()) {
      for (const item of repo.items.values()) {
        const review = item.pull?.reviews.find((r) => r.nodeId === nodeId);
        if (review) return { item: item as SimPullItem, review };
      }
    }

    return null;
  }

  // The code under the thread changed since: its file isn't the same in the head.
  isOutdated(item: SimPullItem, root: SimReviewComment): boolean {
    const repo = this.repo(item.repo);

    return (
      root.commitId !== item.pull.headSha && repo.commits.get(root.commitId)?.tree.get(root.path) !== repo.commits.get(item.pull.headSha)?.tree.get(root.path)
    );
  }

  setResolved(root: SimReviewComment, resolved: boolean): void {
    root.resolved = resolved;
  }

  pendingOf(item: SimPullItem, viewer: SimUser): SimReview | null {
    return item.pull.reviews.find((r) => r.state === 'PENDING' && r.user.id === viewer.id) ?? null;
  }

  // A review: pending without an event (GitHub keeps one per person), or
  // sent with one. Approving one's own pull request is refused, as GitHub does.
  addReview(item: SimPullItem, by: SimUser, input: { event?: SimReviewEvent; body?: string; commitId?: string }): SimReview {
    if (input.event && input.event !== 'COMMENT' && item.user.id === by.id) {
      throw new SimGraphqlError('UNPROCESSABLE', `Can not ${input.event === 'APPROVE' ? 'approve' : 'request changes on'} your own pull request`);
    }
    if (!input.event && this.pendingOf(item, by)) throw new SimGraphqlError('UNPROCESSABLE', 'User can only have one pending review per pull request');

    const commitId = input.commitId ?? item.pull.headSha;
    if (!this.repo(item.repo).shas.has(commitId)) throw new SimGraphqlError('UNPROCESSABLE', `No commit found for SHA: ${commitId}`);

    const id = this.id();
    const review: SimReview = {
      id,
      nodeId: `PRR_${id}`,
      user: by,
      state: input.event ? STATE_OF[input.event] : 'PENDING',
      body: input.body ?? '',
      commitId,
      submittedAt: this.now(),
    };
    item.pull.reviews.push(review);
    this.touch(item);

    return review;
  }

  submitReview(item: SimPullItem, review: SimReview, event: SimReviewEvent, body: string): void {
    if (review.state !== 'PENDING') throw new SimGraphqlError('UNPROCESSABLE', 'Can not submit a review that is not pending');
    if (event !== 'COMMENT' && item.user.id === review.user.id) throw new SimGraphqlError('UNPROCESSABLE', 'Can not approve your own pull request');

    Object.assign(review, { state: STATE_OF[event], body, submittedAt: this.now() });
    this.touch(item);
  }

  // A pending review goes away with its comments.
  deleteReview(item: SimPullItem, review: SimReview): void {
    if (review.state !== 'PENDING') throw new SimGraphqlError('UNPROCESSABLE', 'Can not delete a review that is not pending');

    item.pull.reviews.splice(item.pull.reviews.indexOf(review), 1);
    item.pull.reviewComments = item.pull.reviewComments.filter((c) => c.reviewId !== review.id);
  }

  // ── Viewed files and reactions ──

  setViewed(item: SimPullItem, viewer: SimUser, path: string, viewed: boolean): void {
    const marked = item.pull.viewed.get(viewer.login) ?? new Map<string, string | null>();
    if (viewed) marked.set(path, this.repo(item.repo).commits.get(item.pull.headSha)?.tree.get(path) ?? null);
    else marked.delete(path);
    item.pull.viewed.set(viewer.login, marked);
  }

  // GitHub's viewerViewedState: one marked that changed since is DISMISSED.
  viewedState(item: SimPullItem, viewer: SimUser, path: string): 'VIEWED' | 'UNVIEWED' | 'DISMISSED' {
    const marked = item.pull.viewed.get(viewer.login);
    if (!marked?.has(path)) return 'UNVIEWED';

    return marked.get(path) === (this.repo(item.repo).commits.get(item.pull.headSha)?.tree.get(path) ?? null) ? 'VIEWED' : 'DISMISSED';
  }

  // Already there: nothing, and false (GitHub answers 200 instead of 201).
  react(comment: { reactions: Array<{ content: string; user: SimUser; createdAt: Date }> }, by: SimUser, content: string): boolean {
    if (comment.reactions.some((r) => r.content === content && r.user.id === by.id)) return false;

    comment.reactions.push({ content, user: by, createdAt: this.now() });

    return true;
  }
}
