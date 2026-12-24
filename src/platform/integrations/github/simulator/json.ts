import { pullPaths } from './pull-code.js';
import { WEB } from './web-url.js';
import type { SimGitCommit, SimGitEntry, SimGitFile } from './git.js';
import type { GithubSimulator, SimCheckRun, SimComment, SimItem, SimPull, SimRepo, SimReview, SimReviewComment, SimStatus, SimUser } from './state.js';

// The simulator's state as GitHub's JSON: the REST shapes with the real
// API's field names, and the GraphQL nodes the operations in graphql.ts
// answer with. Only the fields ronin reads, or might; the recordings of the
// real API (S3 step 1, PR 4) check that they keep its shape.

export { WEB };

const REACTIONS = ['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes'];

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
  const mergeable = sim.mergeableOf(item);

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
    requested_reviewers: pull.requestedReviewers.map(userJson),
    head: refJson(sim, item, pull.head, pull.headSha),
    base: refJson(sim, item, pull.base, repo.branches.get(pull.base) ?? ''),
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
          mergeable: item.state === 'open' ? mergeable : null,
          mergeable_state: item.state !== 'open' ? 'unknown' : pull.draft ? 'draft' : mergeable === false ? 'dirty' : blocker ? 'blocked' : 'clean',
          comments: item.comments.length,
          review_comments: pull.reviewComments.length,
        }
      : {}),
  };
}

// A comment's reactions as REST sums them up, each content with its count.
export function reactionsJson(comment: SimComment, url: string) {
  const counts = Object.fromEntries(REACTIONS.map((r) => [r, comment.reactions.filter((x) => x.content === r).length]));

  return { url: `${url}/reactions`, total_count: comment.reactions.length, ...counts };
}

export function commentJson(item: SimItem, comment: SimComment, api: string) {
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
    url: `${api}/repos/${item.repo}/issues/comments/${comment.id}`,
    reactions: reactionsJson(comment, `${api}/repos/${item.repo}/issues/comments/${comment.id}`),
  };
}

export function reviewCommentUrl(item: SimItem, comment: SimReviewComment): string {
  return `${WEB}/${item.repo}/pull/${item.number}#discussion_r${comment.id}`;
}

export function reviewCommentJson(item: SimItem & { pull: SimPull }, comment: SimReviewComment, api: string) {
  const thread = item.pull.threads.find((t) => t.id === comment.threadId);
  const first = thread?.comments[0];

  return {
    id: comment.id,
    node_id: comment.nodeId,
    body: comment.body,
    user: userJson(comment.user),
    path: comment.path,
    subject_type: comment.line === null ? 'file' : 'line',
    line: comment.line,
    original_line: comment.line,
    start_line: comment.startLine,
    side: comment.side,
    commit_id: comment.commitId,
    original_commit_id: comment.commitId,
    pull_request_review_id: comment.reviewId,
    ...(first && first.id !== comment.id ? { in_reply_to_id: first.id } : {}),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.updatedAt),
    html_url: reviewCommentUrl(item, comment),
    pull_request_url: `${api}/repos/${item.repo}/pulls/${item.number}`,
    url: `${api}/repos/${item.repo}/pulls/comments/${comment.id}`,
    reactions: reactionsJson(comment, `${api}/repos/${item.repo}/pulls/comments/${comment.id}`),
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
    submitted_at: iso(review.submittedAt),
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

// ── Code (git mode) ──

// GitHub's contents API gives a file's bytes up to 1 MB; past that, read raw.
const MAX_CONTENT = 1024 * 1024;

export function fileJson(repo: string, sha: string, file: SimGitFile) {
  return {
    filename: file.path,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.additions + file.deletions,
    blob_url: `${WEB}/${repo}/blob/${sha}/${file.path}`,
    ...(file.previousPath ? { previous_filename: file.previousPath } : {}),
    ...(file.patch !== null ? { patch: file.patch } : {}),
  };
}

// The commit's author and committer aren't GitHub users: only git's names.
export function commitJson(repo: string, commit: SimGitCommit, api: string, files?: SimGitFile[]) {
  const additions = files?.reduce((n, f) => n + f.additions, 0) ?? 0;
  const deletions = files?.reduce((n, f) => n + f.deletions, 0) ?? 0;

  return {
    sha: commit.sha,
    node_id: `C_${commit.sha}`,
    commit: {
      message: commit.message,
      author: commit.author,
      committer: commit.committer,
      tree: { sha: commit.tree, url: `${api}/repos/${repo}/git/trees/${commit.tree}` },
      url: `${api}/repos/${repo}/git/commits/${commit.sha}`,
    },
    author: null,
    committer: null,
    parents: commit.parents.map((sha) => ({ sha, url: `${api}/repos/${repo}/commits/${sha}`, html_url: `${WEB}/${repo}/commit/${sha}` })),
    html_url: `${WEB}/${repo}/commit/${commit.sha}`,
    url: `${api}/repos/${repo}/commits/${commit.sha}`,
    ...(files ? { stats: { additions, deletions, total: additions + deletions }, files: files.map((f) => fileJson(repo, commit.sha, f)) } : {}),
  };
}

export function compareJson(
  repo: string,
  api: string,
  at: { base: SimGitCommit; head: SimGitCommit; mergeBase: SimGitCommit; ahead: SimGitCommit[]; behind: number; files: SimGitFile[] },
) {
  const { ahead, behind } = at;
  const status = ahead.length === 0 ? (behind === 0 ? 'identical' : 'behind') : behind === 0 ? 'ahead' : 'diverged';
  const head = at.head.sha;

  return {
    status,
    ahead_by: ahead.length,
    behind_by: behind,
    total_commits: ahead.length,
    base_commit: commitJson(repo, at.base, api),
    merge_base_commit: commitJson(repo, at.mergeBase, api),
    commits: ahead.map((c) => commitJson(repo, c, api)),
    files: at.files.map((f) => fileJson(repo, head, f)),
    html_url: `${WEB}/${repo}/compare/${at.base.sha}...${head}`,
    url: `${api}/repos/${repo}/compare/${at.base.sha}...${head}`,
  };
}

// A file in base64 (empty past 1 MB, like GitHub), or a directory's entries.
export function contentJson(repo: string, ref: string, entry: SimGitEntry, api: string) {
  const url = (path: string) => `${api}/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`;

  if (entry.type === 'dir') {
    return entry.entries.map((e) => ({
      type: e.type,
      name: e.name,
      path: e.path,
      sha: e.sha,
      size: e.size,
      url: url(e.path),
      html_url: `${WEB}/${repo}/${e.type === 'dir' ? 'tree' : 'blob'}/${ref}/${e.path}`,
    }));
  }

  const big = entry.content.length > MAX_CONTENT;

  return {
    type: 'file',
    name: entry.path.split('/').at(-1),
    path: entry.path,
    sha: entry.sha,
    size: entry.content.length,
    encoding: big ? 'none' : 'base64',
    content: big ? '' : entry.content.toString('base64'),
    url: url(entry.path),
    html_url: `${WEB}/${repo}/blob/${ref}/${entry.path}`,
  };
}

// ── GraphQL nodes ──

export function actorNode(user: SimUser) {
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

const mergeableNode = (mergeable: boolean | null) => (mergeable === null ? 'UNKNOWN' : mergeable ? 'MERGEABLE' : 'CONFLICTING');

export function pullNode(sim: GithubSimulator, item: SimItem & { pull: SimPull }) {
  const { pull } = item;
  const repo = sim.repo(item.repo);
  const latest = new Map<string, SimReview>();
  for (const r of pull.reviews) if (r.state !== 'PENDING') latest.set(r.user.login, r);
  const paths = pullPaths(sim, item);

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
    headRefName: pull.head,
    headRefOid: pull.headSha,
    baseRefName: pull.base,
    mergeable: mergeableNode(sim.mergeableOf(item)),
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
    // Without git the simulator keeps no files: a pull request changes one.
    changedFiles: paths ? paths.length : 1,
    isCrossRepository: false,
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
