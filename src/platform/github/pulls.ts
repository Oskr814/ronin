import { sameLogin } from './login.js';
import { config } from '../config/config.js';
import { activeRepo } from '../agents/repo-context.js';
import { log } from '../logger.js';
import type { OwnApproval } from '../state/local-state.js';
import { PR_JSON_FIELDS, type PullRequestStatus, type RawPr, getPullRequestStatus, toPullRequestStatuses } from './checks.js';
import { gh, ghApi, signed } from './gh-call.js';
import { PR_LIST_LIMIT, listOpenPrs } from './snapshot.js';

export interface ExternalPr {
  number: number;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  isCrossRepository: boolean;
}

interface RawExternalPr {
  number: number;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  author: { login: string } | null;
  isCrossRepository: boolean;
}

export interface RawExternalPrForFilter {
  isDraft: boolean;
  author: { login: string } | null;
}

// Extracted from listAllOpenExternalPrs's own filter so the two guards that
// keep ronin from reviewing its own PRs and work-in-progress drafts are
// directly testable — pure logic, no `gh` shelling. A null author (deleted
// account / ghost) is never the bot, so it stays in.
export function isExternalReviewable(pr: RawExternalPrForFilter, botLogin: string): boolean {
  return !pr.isDraft && !sameLogin(pr.author?.login, botLogin);
}

// Counterpart to listAllOpenRoninPrs above, for the opposite set: every open
// PR ronin did NOT open (author excluded, not branch-name-filtered — see
// docs/superpowers/specs/2026-08-20-external-pr-review-design.md). Draft PRs
// are excluded here too, same as the rest of the pipeline.
export async function listAllOpenExternalPrs(): Promise<ExternalPr[]> {
  const raw = await listOpenPrs<RawExternalPr>('number,isDraft,headRefName,headRefOid,baseRefName,author,isCrossRepository');
  if (raw.length === PR_LIST_LIMIT) {
    log.error(`listAllOpenExternalPrs: alcanzó el límite de ${PR_LIST_LIMIT} — puede haber pull requests no traídos, subir PR_LIST_LIMIT`);
  }
  return raw
    .filter((pr) => isExternalReviewable(pr, config.githubLogin))
    .map((pr) => ({
      number: pr.number,
      headRefName: pr.headRefName,
      headRefOid: pr.headRefOid,
      baseRefName: pr.baseRefName,
      isCrossRepository: pr.isCrossRepository,
    }));
}

// Every open PR, drafts and forks included — what decides which /preview
// worktrees still have a PR to show (see preview.ts's sweepPreviews).
// …and the commit each one is at, to notice a preview left behind by new
// commits.
export async function listOpenPrHeads(): Promise<Array<{ number: number; headRefOid: string }>> {
  return (await listOpenPrs<{ number: number; headRefOid: string }>('number,headRefOid')).map((pr) => ({ number: pr.number, headRefOid: pr.headRefOid }));
}

export interface PrHead {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  title: string;
  body: string;
}

// Every open PR, with what auto-merge.ts decides on: its review and checks
// (read the same way as listAllOpenRoninPrs), whether it conflicts with its
// base, and its labels. All of them, not just the labeled ones: a PR whose
// base is another open PR's branch is part of a stack, and merging it would
// land it in that branch instead of the root.
export interface AutoMergeCandidate {
  status: PullRequestStatus;
  conflicting: boolean;
  labels: string[];
}

export async function listOpenPrsForAutoMerge(): Promise<AutoMergeCandidate[]> {
  const raw = await listOpenPrs<RawPr & { labels: Array<{ name: string }> }>(`${PR_JSON_FIELDS},labels`);
  const statuses = await toPullRequestStatuses(raw);
  return raw.map((pr, i) => ({
    status: statuses[i],
    conflicting: pr.mergeable === 'CONFLICTING',
    labels: pr.labels.map((l) => l.name),
  }));
}

export async function getPrHead(prNumber: number): Promise<PrHead> {
  return JSON.parse(await gh(['pr', 'view', String(prNumber), '--json', 'state,headRefOid,headRefName,baseRefName,isCrossRepository,title,body'])) as PrHead;
}

async function listOpenPrsWithBase(baseBranch: string): Promise<number[]> {
  const stdout = await gh(['pr', 'list', '--state', 'open', '--base', baseBranch, '--limit', String(PR_LIST_LIMIT), '--json', 'number']);
  return (JSON.parse(stdout) as Array<{ number: number }>).map((p) => p.number);
}

// Called after ronin's own merges (mergePullRequest) and after a human
// merges a slice PR (tick.ts's syncMergedSlices).
export async function retargetDependents(mergedBranch: string, newBase: string): Promise<void> {
  // Retargets any PR still based on this now-merged branch onto the merged
  // PR's own base (always `main` in practice, since only the bottom of a stack ever
  // merges — see docs/superpowers/specs/2026-07-28-stacked-prs-design.md §1).
  // GitHub does NOT auto-retarget dependent PRs when their base branch is
  // deleted, contrary to what this function used to assume — it auto-CLOSES
  // them instead, even with a clean, conflict-free diff. Discovered live: PR
  // #231 got closed this way when PR #230's branch was deleted, racing
  // GitHub's own (nonexistent) retarget behavior. So this stays explicit.
  // REST, not `gh pr edit` — the latter also fetches the updated PR back
  // (including project-card fields) to print it, and that GraphQL query now
  // errors on any repo that ever touched Projects Classic, even though the
  // base-branch edit itself already succeeded. Discovered live: PR #238 was
  // already correctly retargeted to main after this "failed".
  //
  // Same class of bug shows up on this PATCH call too — discovered live on
  // PR #239, which threw "422 Validation Failed" here yet ended up with the
  // right base anyway. So a throw doesn't necessarily mean the retarget
  // didn't happen: re-check the actual base before deciding whether to
  // propagate the error, instead of costing a whole retry cycle over a
  // response-layer flake.
  for (const dependent of await listOpenPrsWithBase(mergedBranch)) {
    try {
      await ghApi(['api', '--method', 'PATCH', `repos/${activeRepo().productRepo}/pulls/${dependent}`, '-f', `base=${newBase}`]);
    } catch (error) {
      const current = await getPullRequestStatus(dependent);
      if (current.baseRefName !== newBase) throw error;
    }
  }
}

// Hard gate lives here, not just in docs: refuses to merge anything without
// an explicit human approval, regardless of what a caller passes in. On
// GitHub, or given in ronin (#658: one's own PR in personal mode, which
// GitHub doesn't let its author approve) on the head the PR is on now; that
// one goes with --admin when the repo asks for it (mergeAsAdmin), for a
// branch protection that wants an approval on GitHub.
export async function mergePullRequest(prNumber: number, approved: { here?: OwnApproval; admin?: boolean } = {}): Promise<void> {
  const status = await getPullRequestStatus(prNumber);
  const here = status.reviewDecision !== 'CHANGES_REQUESTED' && approved.here?.sha === status.headRefOid;
  if (status.reviewDecision !== 'APPROVED' && !here) {
    throw new Error(`Refusing to merge PR #${prNumber}: reviewDecision is "${status.reviewDecision}", not APPROVED`);
  }
  // --squash fails outright on contoso — squash merges are disabled at the
  // repo settings level (found live: `gh pr merge --squash` errors with
  // "Squash merges are not allowed on this repository"). --merge is what's
  // actually enabled there (along with --rebase); hardcoded rather than
  // detected at runtime since PRODUCT_REPO is a single fixed target today.
  await gh(['pr', 'merge', String(prNumber), '--merge', ...(here && status.reviewDecision !== 'APPROVED' && approved.admin ? ['--admin'] : [])]);

  await retargetDependents(status.headRefName, status.baseRefName);
  // No manual branch delete here: PRODUCT_REPO has "Automatically delete
  // head branches" enabled at the repo-settings level (confirmed live via
  // `gh api repos/<repo> --jq .delete_branch_on_merge` → true), so GitHub
  // deletes the branch itself right after the merge above. An earlier
  // version of this function also issued its own
  // `DELETE git/refs/heads/<branch>` call here as a safety net, but that
  // raced GitHub's own automatic deletion and lost, throwing an unhandled
  // "422 Reference does not exist" that crashed the run. Discovered live.
}

export async function findOpenPrByHead(headBranch: string): Promise<PullRequestStatus | null> {
  const stdout = await gh(['pr', 'list', '--state', 'open', '--head', headBranch, '--json', PR_JSON_FIELDS]);
  const raw = JSON.parse(stdout) as RawPr[];
  return raw.length > 0 ? (await toPullRequestStatuses(raw.slice(0, 1)))[0] : null;
}

export async function listOpenPrsByHeadPrefix(prefix: string): Promise<PullRequestStatus[]> {
  return toPullRequestStatuses((await listOpenPrs<RawPr>(PR_JSON_FIELDS)).filter((pr) => pr.headRefName.startsWith(prefix)));
}

// REST, not `gh pr create`: same deprecated-Projects GraphQL failure as `gh
// pr edit` (see setPullRequestBody).
export async function createPullRequest(opts: { head: string; base: string; title: string; body: string; draft: boolean }): Promise<number> {
  const stdout = await ghApi([
    'api',
    '-X',
    'POST',
    `repos/${activeRepo().productRepo}/pulls`,
    '-f',
    `head=${opts.head}`,
    '-f',
    `base=${opts.base}`,
    '-f',
    `title=${opts.title}`,
    '-f',
    `body=${signed(opts.body)}`,
    '-F',
    `draft=${opts.draft}`,
  ]);
  return (JSON.parse(stdout) as { number: number }).number;
}

export async function markPullRequestReady(prNumber: number): Promise<void> {
  await gh(['pr', 'ready', String(prNumber)]);
}
