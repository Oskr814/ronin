import { config } from '../config/config.js';
import { activeRepo } from '../agents/repo-context.js';
import type { FailedCheck } from '../agents/failure-signature.js';
import { log } from '../logger.js';
import { rememberedRepoCi } from '../state/local-state.js';
import { timedGithub } from '../timing.js';
import { recordActionsExhausted } from '../integrations/github/quota.js';
import { execFileAsync, gh, ghApi } from './gh-call.js';

export interface PullRequestStatus {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  checksPassing: boolean;
  // True while CI hasn't finished yet (no checks reported at all, or any
  // entry still queued/in-progress, conclusion === null) — distinguishes
  // "not done running" from "actually failed" (checksPassing === false for
  // both, otherwise indistinguishable to a caller). See final review Fix 6.
  checksPending: boolean;
  mergeable: boolean;
  headRefName: string;
  // The head commit: the internal review of ronin's own PRs (#194) is per
  // commit, and auto-merge waits for the one of the head.
  headRefOid: string;
  // The branch this PR merges into. Needed to notice when the bottom of a
  // stack's base never got auto-retargeted to the root branch (e.g. a human
  // merged the predecessor from the GitHub UI without --delete-branch) — see
  // final review Fix 1.
  baseRefName: string;
  isDraft: boolean;
  // Read so the supervisor can tell whether a ronin PR already carries the
  // command cheat sheet (see help.ts's withHelpFooter) without a per-PR call.
  body: string;
}

// Same field set works for both `gh pr view` (one PR) and `gh pr list` (many)
// — confirmed via `gh pr list --json` with no value, which prints the list of
// valid fields and includes every one of these. Shared so the two call sites
// (a single fresh re-read vs. the batched per-tick list) can never drift
// apart and silently stop returning a field the other relies on.
export const PR_JSON_FIELDS = 'number,state,reviewDecision,statusCheckRollup,mergeable,headRefName,headRefOid,baseRefName,isDraft,body';

export interface RawPr {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  reviewDecision: PullRequestStatus['reviewDecision'] | null;
  statusCheckRollup: RollupEntry[];
  mergeable: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  isDraft: boolean;
  body: string | null;
}

// One entry of a PR's statusCheckRollup. GitHub mixes two kinds: a CheckRun
// (GitHub Actions and Checks-API apps) reports `conclusion`, a
// StatusContext (the commit statuses API) reports `state` and has no
// `conclusion` at all.
export interface RollupEntry {
  __typename?: 'CheckRun' | 'StatusContext';
  conclusion?: string | null;
  context?: string;
  state?: string;
}

type CheckOutcome = 'passed' | 'pending' | 'failed';

export function checkOutcome(c: RollupEntry): CheckOutcome {
  if (c.__typename === 'StatusContext') {
    if (c.state === 'SUCCESS') return 'passed';
    if (c.state === 'FAILURE' || c.state === 'ERROR') return 'failed';
    return 'pending'; // PENDING, EXPECTED
  }
  // A still-running CheckRun reports conclusion as "" (empty string), not
  // null — discovered live on PR #238, where an in-progress "Integration
  // Tests" run got misread as an actual failure and spuriously triggered
  // fix-e2e. Treat both null and "" as "not concluded yet".
  if (!c.conclusion) return 'pending';
  // NEUTRAL and SKIPPED are concluded-but-not-a-failure (e.g. a workflow
  // that no-ops on this diff, or a required-only check GitHub skips) —
  // `gh pr checks` itself doesn't count them as failures. Discovered live
  // on PR #601: a NEUTRAL/SKIPPED entry alongside otherwise-SUCCESS checks
  // made checksPassing false while checksPending was also false, spuriously
  // triggering fix-e2e on a PR with nothing actually failing.
  return c.conclusion === 'SUCCESS' || c.conclusion === 'NEUTRAL' || c.conclusion === 'SKIPPED' ? 'passed' : 'failed';
}

// What the PR's CI says about its code. ronin's own statuses (ronin/review,
// ronin/fix-comments, ronin/thread-reply — tick.ts's setReviewStatus) are
// left out: they report ronin's work on the PR, not the code. Read as CI, a
// StatusContext (no `conclusion`) used to keep checksPending true forever
// once ronin had reviewed a slice PR (Contoso/contoso#401,
// northwind/shoppingcart#849), and a ronin/* "error" would have sent
// fix-e2e after a CI failure that doesn't exist.
//
// `ci`: whether the repo runs CI at all (repoRunsCi). Without, no check
// will ever come, and none is passing: the PR doesn't wait for one.
const ciOf = (rollup: RollupEntry[]) => rollup.filter((c) => !(c.__typename === 'StatusContext' && c.context?.startsWith('ronin/')));

export function checksStatus(rollup: RollupEntry[], ci = true): { checksPassing: boolean; checksPending: boolean } {
  const outcomes = ciOf(rollup).map(checkOutcome);
  if (outcomes.length === 0 && !ci) return { checksPassing: true, checksPending: false };
  return {
    checksPassing: outcomes.length > 0 && outcomes.every((o) => o === 'passed'),
    checksPending: outcomes.length === 0 || outcomes.includes('pending'),
  };
}

// Whether the repo runs CI: it has a GitHub Actions workflow. A repo with
// none never gets checks, and its PRs would wait for them until the planner
// blocks them ("CI nunca reportó resultados"). Kept in the local state for
// 10 minutes, since each tick is a process of its own; when it can't be
// read, it does, as before: better to wait than to merge without the CI a
// repo has.
export async function readRepoCi(read: () => Promise<string>): Promise<boolean | null> {
  try {
    const count = (JSON.parse(await read()) as { total_count?: unknown }).total_count;
    return typeof count === 'number' ? count > 0 : null;
  } catch {
    return null;
  }
}

export function repoRunsCi(repo: string): Promise<boolean> {
  return rememberedRepoCi(repo, () => readRepoCi(() => ghApi(['api', `repos/${repo}/actions/workflows?per_page=1`])));
}

// Only asked when a PR has no checks of its own: a repo whose PRs report
// checks runs CI, and costs nothing more.
export async function toPullRequestStatuses(raw: RawPr[]): Promise<PullRequestStatus[]> {
  const ci = raw.some((pr) => ciOf(pr.statusCheckRollup).length === 0) ? await repoRunsCi(activeRepo().productRepo) : true;
  return raw.map((pr) => toPullRequestStatus(pr, ci));
}

function toPullRequestStatus(raw: RawPr, ci = true): PullRequestStatus {
  return {
    number: raw.number,
    state: raw.state,
    reviewDecision: raw.reviewDecision ?? '',
    ...checksStatus(raw.statusCheckRollup, ci),
    mergeable: raw.mergeable === 'MERGEABLE',
    headRefName: raw.headRefName,
    headRefOid: raw.headRefOid,
    baseRefName: raw.baseRefName,
    isDraft: raw.isDraft,
    body: raw.body ?? '',
  };
}

// The checks failing on a PR, each with its job log when it's a GitHub
// Actions job — what failure-signature.ts fingerprints. A log that can't be
// read leaves that check with its name alone, never fails the whole read.
const FAILED_CHECKS_MAX = 10;

const JOB_LOG_MAX_BUFFER = 64 * 1024 * 1024;

const ACTIONS_JOB_URL = /\/actions\/runs\/\d+\/job\/(\d+)/;

interface RawCheck {
  __typename: 'CheckRun' | 'StatusContext';
  name?: string;
  conclusion?: string | null;
  detailsUrl?: string;
  context?: string;
  state?: string;
}

export async function getFailedChecks(prNumber: number): Promise<FailedCheck[]> {
  const stdout = await gh(['pr', 'view', String(prNumber), '--json', 'statusCheckRollup']);
  const rollup = (JSON.parse(stdout) as { statusCheckRollup: RawCheck[] }).statusCheckRollup;
  // Same reading of "failed" as toPullRequestStatus's checksPassing; ronin's
  // own statuses (ronin/review, ronin/fix-comments) report its work on the
  // PR, not the code, so they're no part of why CI fails.
  const failed = rollup
    .filter((c) =>
      c.__typename === 'StatusContext'
        ? (c.state === 'FAILURE' || c.state === 'ERROR') && !c.context?.startsWith('ronin/')
        : !!c.conclusion && !['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion),
    )
    .slice(0, FAILED_CHECKS_MAX);
  return Promise.all(
    failed.map(async (c) => {
      const name = c.name ?? c.context ?? '?';
      const jobId = c.detailsUrl?.match(ACTIONS_JOB_URL)?.[1];
      if (!jobId) return { name, log: '' };
      try {
        const { stdout: jobLog } = await timedGithub(() =>
          execFileAsync('gh', ['api', `repos/${activeRepo().productRepo}/actions/jobs/${jobId}/logs`], {
            env: { ...process.env, GH_TOKEN: config.githubToken },
            maxBuffer: JOB_LOG_MAX_BUFFER,
          }),
        );
        return { name, log: jobLog };
      } catch (error) {
        log.info(`getFailedChecks: no se pudo leer el log del job ${jobId} (pull request #${prNumber}): ${(error as Error).message}`);
        return { name, log: '', ...((await ranOutOfMinutes(jobId)) ? { outOfMinutes: true } : {}) };
      }
    }),
  );
}

// GitHub's note on a job it didn't start because the repo's Actions
// minutes ran out (#474); such a job has no log.
export const OUT_OF_MINUTES = /spending limit|account payments|billing/i;

// Seen, it goes to the quota registry: the repo's minutes are out until
// the month ends (#508).
async function ranOutOfMinutes(jobId: string): Promise<boolean> {
  try {
    const notes = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/check-runs/${jobId}/annotations`])) as Array<{ message?: string }>;
    const out = notes.some((n) => OUT_OF_MINUTES.test(n.message ?? ''));
    if (out) await recordActionsExhausted(activeRepo().productRepo);
    return out;
  } catch {
    return false;
  }
}

export async function getPullRequestStatus(prNumber: number): Promise<PullRequestStatus> {
  const stdout = await gh(['pr', 'view', String(prNumber), '--json', PR_JSON_FIELDS]);
  return (await toPullRequestStatuses([JSON.parse(stdout) as RawPr]))[0];
}
