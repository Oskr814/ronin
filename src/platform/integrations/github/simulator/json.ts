import type { GithubSimulator, SimCheckRun, SimComment, SimItem, SimPull, SimRepo, SimReview, SimReviewComment, SimStatus, SimUser } from './state.js';

// The simulator's state as GitHub's JSON: the REST shapes with the real
// API's field names, and the GraphQL nodes the operations in graphql.ts
// answer with. Only the fields ronin reads, or might; the recordings of the
// real API (S3 step 1, PR 4) check that they keep its shape.

const WEB = 'https://github.com';

export function iso(date: Date | null): string | null {
  return date ? date.toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
}

export function userJson(user: SimUser) {
  return { login: user.login, id: user.id, node_id: user.nodeId, type: user.type, site_admin: false, html_url: `${WEB}/${user.login}` };
}

export function repoJson(repo: SimRepo, api: string, viewer: SimUser | null) {
  return {
    id: repo.id,
    node_id: repo.nodeId,
    name: repo.name,
    full_name: repo.fullName,
    owner: { login: repo.owner },
    private: true,
    default_branch: repo.defaultBranch,
    allow_auto_merge: repo.allowAutoMerge,
    html_url: `${WEB}/${repo.fullName}`,
    url: `${api}/repos/${repo.fullName}`,
    permissions: { admin: false, push: viewer?.permission === 'write', pull: true },
  };
}

function labelJson(repo: string, name: string) {
  return { name, color: 'ededed', default: false, description: null, url: `${WEB}/${repo}/labels/${encodeURIComponent(name)}` };
}

export function issueJson(item: SimItem, api: string) {
  const kind = item.pull ? 'pull' : 'issues';

  return {
    id: item.id,
    node_id: item.nodeId,
    number: item.number,
    title: item.title,
    body: item.body,
    user: userJson(item.user),
    labels: item.labels.map((l) => labelJson(item.repo, l)),
    state: item.state,
    state_reason: item.stateReason,
    locked: false,
    assignee: item.assignees[0] ? userJson(item.assignees[0]) : null,
    assignees: item.assignees.map(userJson),
    comments: item.comments.length,
    created_at: iso(item.createdAt),
    updated_at: iso(item.updatedAt),
    closed_at: iso(item.closedAt),
    html_url: `${WEB}/${item.repo}/${kind}/${item.number}`,
    url: `${api}/repos/${item.repo}/issues/${item.number}`,
    repository_url: `${api}/repos/${item.repo}`,
    ...(item.pull
      ? {
          pull_request: {
            url: `${api}/repos/${item.repo}/pulls/${item.number}`,
            html_url: `${WEB}/${item.repo}/pull/${item.number}`,
            merged_at: iso(item.pull.mergedAt),
          },
        }
      : {}),
  };
}

function refJson(sim: GithubSimulator, item: SimItem, ref: string, sha: string) {
  const repo = sim.repo(item.repo);

  return { label: `${repo.owner}:${ref}`, ref, sha, repo: { full_name: repo.fullName, name: repo.name, owner: { login: repo.owner } } };
}

// `full`: GET /pulls/{n} also says whether it merged and can be merged;
// the list (GET /pulls) leaves those out, like GitHub.
export function pullJson(sim: GithubSimulator, item: SimItem & { pull: SimPull }, api: string, full: boolean) {
  const { pull } = item;
  const repo = sim.repo(item.repo);
  const blocker = item.state === 'open' ? sim.mergeBlocker(item) : null;

  return {
    id: item.id,
    node_id: item.nodeId,
    number: item.number,
    title: item.title,
    body: item.body,
    user: userJson(item.user),
    state: item.state,
    draft: pull.draft,
    labels: item.labels.map((l) => labelJson(item.repo, l)),
    assignees: item.assignees.map(userJson),
    requested_reviewers: [],
    head: refJson(sim, item, pull.head, pull.headSha),
    base: refJson(sim, item, pull.base, sim.baseShaOf(item)),
    merged_at: iso(pull.mergedAt),
    merge_commit_sha: pull.mergeCommitSha,
    auto_merge: pull.autoMerge
      ? { enabled_by: userJson(pull.autoMerge.enabledBy), merge_method: pull.autoMerge.mergeMethod.toLowerCase(), commit_title: null, commit_message: null }
      : null,
    created_at: iso(item.createdAt),
    updated_at: iso(item.updatedAt),
    closed_at: iso(item.closedAt),
    html_url: `${WEB}/${item.repo}/pull/${item.number}`,
    url: `${api}/repos/${item.repo}/pulls/${item.number}`,
    issue_url: `${api}/repos/${item.repo}/issues/${item.number}`,
    ...(full
      ? {
          merged: pull.merged,
          merged_by: pull.mergedBy ? userJson(pull.mergedBy) : null,
          mergeable: item.state === 'open' ? pull.mergeable : null,
          mergeable_state: item.state !== 'open' ? 'unknown' : pull.draft ? 'draft' : pull.mergeable === false ? 'dirty' : blocker ? 'blocked' : 'clean',
          comments: item.comments.length,
          review_comments: pull.reviewComments.length,
        }
      : {}),
  };
}

const REACTIONS = ['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes'];

// REST's count of a comment's reactions, one field per kind.
export function reactionsJson(comment: SimComment, url: string) {
  const counts = Object.fromEntries(REACTIONS.map((r) => [r, comment.reactions.filter((x) => x.content === r).length]));

  return { url: `${url}/reactions`, total_count: comment.reactions.length, ...counts };
}

export function commentJson(item: SimItem, comment: SimComment, api: string) {
  const url = `${api}/repos/${item.repo}/issues/comments/${comment.id}`;

  return {
    id: comment.id,
    node_id: comment.nodeId,
    body: comment.body,
    user: userJson(comment.user),
    author_association: 'COLLABORATOR',
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.updatedAt),
    html_url: `${WEB}/${item.repo}/${item.pull ? 'pull' : 'issues'}/${item.number}#issuecomment-${comment.id}`,
    issue_url: `${api}/repos/${item.repo}/issues/${item.number}`,
    url,
    reactions: reactionsJson(comment, url),
  };
}

export function reviewCommentJson(item: SimItem, comment: SimReviewComment, api: string) {
  const url = `${api}/repos/${item.repo}/pulls/comments/${comment.id}`;

  return {
    id: comment.id,
    node_id: comment.nodeId,
    body: comment.body,
    user: userJson(comment.user),
    path: comment.path,
    line: comment.line,
    start_line: comment.startLine,
    side: comment.side,
    subject_type: comment.subjectType,
    in_reply_to_id: comment.inReplyTo ?? undefined,
    commit_id: comment.commitId,
    original_commit_id: comment.commitId,
    pull_request_review_id: comment.reviewId,
    reactions: reactionsJson(comment, url),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.updatedAt),
    html_url: `${WEB}/${item.repo}/pull/${item.number}#discussion_r${comment.id}`,
    pull_request_url: `${api}/repos/${item.repo}/pulls/${item.number}`,
    url,
  };
}

export function reviewJson(item: SimItem, review: SimReview) {
  return {
    id: review.id,
    node_id: review.nodeId,
    user: userJson(review.user),
    body: review.body,
    state: review.state,
    commit_id: review.commitId,
    submitted_at: review.state === 'PENDING' ? undefined : iso(review.submittedAt),
    html_url: `${WEB}/${item.repo}/pull/${item.number}#pullrequestreview-${review.id}`,
  };
}

export function statusJson(status: SimStatus) {
  return {
    id: status.id,
    node_id: status.nodeId,
    state: status.state,
    context: status.context,
    description: status.description,
    target_url: status.targetUrl,
    creator: userJson(status.creator),
    created_at: iso(status.createdAt),
    updated_at: iso(status.createdAt),
  };
}

export function combinedState(states: string[]): 'success' | 'failure' | 'pending' {
  if (states.some((s) => s === 'failure' || s === 'error')) return 'failure';
  if (states.length === 0 || states.some((s) => s === 'pending')) return 'pending';

  return 'success';
}

export function checkRunJson(run: SimCheckRun) {
  return {
    id: run.id,
    name: run.name,
    head_sha: run.headSha,
    status: run.status,
    conclusion: run.conclusion,
    details_url: run.detailsUrl,
    started_at: iso(run.startedAt),
    completed_at: iso(run.completedAt),
    app: { slug: 'github-actions' },
  };
}

// ── GraphQL nodes ──

function actorNode(user: SimUser) {
  return { __typename: user.type, login: user.login, databaseId: user.id, id: user.nodeId };
}

export function issueNode(item: SimItem) {
  return {
    __typename: 'Issue',
    id: item.nodeId,
    databaseId: item.id,
    number: item.number,
    title: item.title,
    body: item.body,
    url: `${WEB}/${item.repo}/issues/${item.number}`,
    state: item.state.toUpperCase(),
    stateReason: item.stateReason?.toUpperCase() ?? null,
    author: actorNode(item.user),
    assignees: { nodes: item.assignees.map(actorNode) },
    labels: { nodes: item.labels.map((name) => ({ name })) },
    createdAt: iso(item.createdAt),
    updatedAt: iso(item.updatedAt),
    closedAt: iso(item.closedAt),
  };
}

function rollupNode(sim: GithubSimulator, repo: SimRepo, sha: string) {
  const statuses = sim.latestStatuses(repo, sha);
  const runs = repo.checkRuns.get(sha) ?? [];
  if (statuses.length === 0 && runs.length === 0) return null;

  const states = [
    ...statuses.map((s) => s.state),
    ...runs.map((r) => (r.status !== 'completed' ? 'pending' : r.conclusion === 'failure' ? 'failure' : 'success')),
  ];

  return {
    state: combinedState(states).toUpperCase(),
    contexts: {
      nodes: [
        ...runs.map((r) => ({
          __typename: 'CheckRun',
          name: r.name,
          status: r.status.toUpperCase(),
          conclusion: r.conclusion?.toUpperCase() ?? null,
          detailsUrl: r.detailsUrl,
        })),
        ...statuses.map((s) => ({
          __typename: 'StatusContext',
          context: s.context,
          state: s.state.toUpperCase(),
          description: s.description,
          targetUrl: s.targetUrl,
        })),
      ],
    },
  };
}

export function pullNode(sim: GithubSimulator, item: SimItem & { pull: SimPull }) {
  const { pull } = item;
  const repo = sim.repo(item.repo);
  const latest = new Map<string, SimReview>();
  for (const r of pull.reviews) if (r.state !== 'PENDING') latest.set(r.user.login, r);

  return {
    __typename: 'PullRequest',
    id: item.nodeId,
    databaseId: item.id,
    number: item.number,
    title: item.title,
    body: item.body,
    url: `${WEB}/${item.repo}/pull/${item.number}`,
    state: pull.merged ? 'MERGED' : item.state.toUpperCase(),
    isDraft: pull.draft,
    merged: pull.merged,
    mergedAt: iso(pull.mergedAt),
    mergedBy: pull.mergedBy ? actorNode(pull.mergedBy) : null,
    isCrossRepository: false,
    mergeCommit: pull.mergeCommitSha ? { oid: pull.mergeCommitSha } : null,
    closingIssuesReferences: { nodes: sim.closingIssues(item).map((i) => ({ number: i.number, repository: { nameWithOwner: i.repo } })) },
    headRefName: pull.head,
    headRefOid: pull.headSha,
    baseRefName: pull.base,
    mergeable: pull.mergeable === null ? 'UNKNOWN' : pull.mergeable ? 'MERGEABLE' : 'CONFLICTING',
    reviewDecision: sim.reviewDecision(item),
    autoMergeRequest: pull.autoMerge
      ? { enabledBy: actorNode(pull.autoMerge.enabledBy), mergeMethod: pull.autoMerge.mergeMethod, enabledAt: iso(pull.autoMerge.enabledAt) }
      : null,
    author: actorNode(item.user),
    assignees: { nodes: item.assignees.map(actorNode) },
    labels: { nodes: item.labels.map((name) => ({ name })) },
    createdAt: iso(item.createdAt),
    updatedAt: iso(item.updatedAt),
    closedAt: iso(item.closedAt),
    latestReviews: {
      nodes: [...latest.values()].map((r) => ({
        author: actorNode(r.user),
        state: r.state,
        body: r.body,
        submittedAt: iso(r.submittedAt),
        commit: { oid: r.commitId },
      })),
    },
    commits: { nodes: [{ commit: { oid: pull.headSha, statusCheckRollup: rollupNode(sim, repo, pull.headSha) } }] },
  };
}
