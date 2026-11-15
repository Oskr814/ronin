import { markProcessed } from '@platform/state/processed-comments.js';
import { claimTableroMentions, isTableroMention, releaseTableroMentions, settleTableroMention } from '@platform/commands/mentions.js';
import { linearIdInPr, linearRefFrom, withLinearLink } from '@platform/linear/linear.js';
import { currentCycle, linearKey } from '@platform/linear/linear-api.js';
import { processLinearAssignments } from '@platform/linear/linear-assign.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createTrackingIssue,
  listManagedIssues,
  listTrackingIssues,
  listAssignedSpecPrs,
  listAssignedIssues,
  addIssueLabel,
  setPrState,
  getSpecPathsFromPr,
  mergeSpecPr,
  commentOnSpecPr,
  closeIssueCompleted,
  getIssueBody,
  setIssueBody,
  markPrReady,
  listAllOpenRoninPrs,
  retargetDependents,
  setIssueState,
  incrementAttemptCount,
  attemptCountFromLabels,
  resetAttemptCount,
  isTransientGhError,
  getPullRequestStatus,
  setReviewStatus,
  listExternalOpenReviewThreads,
  setPullRequestBody,
  listIssueComments,
  changesRequestedOnHead,
  getFailedChecks,
  decrementAttemptCount,
  type TrackingIssue,
  type PullRequestStatus,
  type Comment,
} from '@platform/github/github.js';
import { fetchOriginMain, readSpecFile, extractTitle } from '@domains/slices/index.js';
import { nextUnstartedSlice, hasRemainingSlices, recordSlicePr, markSliceMerged, seedSingleSlice, getSlices } from '@domains/slices/index.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { resetTickMetrics, getTickAgentMetrics } from '@platform/agents/metrics.js';
import { runJobs, type Job } from '@platform/workers/concurrency.js';
import { byPriority, issueJobPriority, priorityOf } from '@platform/workers/priority.js';
import {
  issueResource,
  pinResources,
  prResource,
  tryLockResource,
  unlockResource,
  unpinResources,
  withResourceLock,
  withSlots,
} from '@platform/locks/locks.js';
import { runAgentTask, type AgentTask } from '@platform/agents/agent-task.js';
import { sliceTask } from '@domains/slices/index.js';
import { reviewTask } from '@domains/review/index.js';
import { commandTask } from '@domains/commands/index.js';
import { internalReviewDue, runExternalReview, runInternalReview } from '@domains/review/index.js';
import { getDb } from '@platform/db/db.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { readiness, type Missing } from '@platform/integrations/registry/credentials.js';
import { canLaunch, githubWait, isQuotaWait, logQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import {
  toStackedPrs,
  pickBottomPr,
  prsForIssue,
  planBranch,
  spikeBranch,
  issueFromSliceBranch,
  issueFromSpecBranch,
  sliceIndexFromBranch,
  type StackedPr,
} from '@domains/slices/index.js';
import {
  incrementChecksPendingCount,
  resetChecksPendingCount,
  setLastReviewedSha,
  recordFailureSignature,
  forgetFailureSignature,
  pruneFailureSignatures,
  pruneInternalReviewedSha,
} from '@platform/state/local-state.js';
import { failureSignature, type FailureSignature } from '@platform/agents/failure-signature.js';
import { tryClaim, releaseIfNoLongerInProgress } from '@platform/state/claim.js';
import { removeWorktree, sweepOrphanedWorktrees } from '@platform/git/worktree.js';
import { answerPrMentions, commentOrders, findUnprocessedMentions, isFixCommentsCommand } from '@domains/commands/index.js';
import { withHelpFooter } from '@domains/commands/index.js';
import { findPrsNeedingReview, type ReviewCandidate, type ThreadMentionCandidate, type TrustedFixCandidate } from '@domains/review/index.js';
import {
  findIssueCommands,
  launchPrototypeWorker,
  type ExploreCandidate,
  type PrototypeCandidate,
  type SpecCandidate,
  type SpikeCandidate,
} from '@domains/commands/index.js';
import { processSpecCandidate, findSpecRevisionCandidates, processSpecRevision } from '@domains/slices/index.js';
import { explorationPrs, exploreWorkerBusy, launchExploreWorker, processExplorationPr } from '@domains/explorations/index.js';
import { maybeLaunchNightlyExploration } from '@domains/explorations/index.js';
import { sweepPreviews } from '@domains/previews/index.js';
import { followPortalIssues } from '@domains/portal/follow.js';
import { followCiQuota } from '@domains/ci/quota.js';
import { followDeploys } from '@domains/deploys/follow.js';
import { autoDeploy } from '@domains/deploys/auto.js';
import type { DeployRecord } from '@domains/deploys/store.js';
import { updatesToWrite, writeUpdate } from '@domains/updates/write.js';
import { sweepPortalRequests } from '@domains/portal/launch.js';
import { expirePortalRequests } from '@domains/portal/expire.js';
import { sweepMeetings } from '@domains/meetings/launch.js';
import { sweepAutoMerge } from '@domains/commands/index.js';
import { concurrencyFor, config, LABEL_DIRECT_ISSUE, LABEL_MANAGED, LABEL_STACK_PRS, LABEL_STATES, type SpecStatus } from '@platform/config/config.js';
import { doubleWrite } from '@domains/model/double-write.js';
import { settleQuotaBlocks } from '@domains/model/quota-blocks.js';
import { inShadow, observe, observeOn, observeQuotaCut, plannerDeps, shadowDecide, skipShadow } from './planner-shadow.js';
import { decideOn, reflectOn } from '@domains/model/flag.js';
import { closedOutsideIssues, delegatedIssues, finishClosedOutside, ingestTracker, issuesConnectionOf, workingIssues } from '@domains/model/ingest.js';
import type { BlockReason } from '@domains/planner/decide.js';
import { execute, type Effects } from '@domains/planner/execute.js';
import { planWork } from '@domains/planner/planner.js';
import { describe as describeAction } from '@domains/planner/shadow.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { log } from '@platform/logger.js';
import { GITHUB_SPAN, githubOpsOf, measure, type Measurement } from '@platform/timing.js';
import { withGithubMemo, type EventComment } from '@platform/github/run-memo.js';
import { host } from '@platform/host/host.js';

// Best-effort — prints "unknown" rather than throwing if this checkout ever
// runs without a .git dir (e.g. a packaged install). Exists so a stale
// `dist/` (built from a commit behind origin/main) shows up in the log
// instead of silently running old logic — see
// docs/superpowers/specs/2026-07-28-stacked-prs-design.md, discovered while
// debugging issue #228 stalling on stale code.
async function currentCommit(): Promise<string> {
  try {
    const { stdout } = await host().exec('git', ['rev-parse', '--short', 'HEAD']);
    return stdout.trim();
  } catch {
    return 'unknown';
  }
}

function prUrl(prNumber: number): string {
  return `https://github.com/${activeRepo().productRepo}/pull/${prNumber}`;
}

// The state label, and the same in ronin's model when the repo has the
// double write on (#501, §8 step 2): blocked opens the block notifyBlocker
// just recorded. With reflect (§8 step 3) only the model is written, and
// the labels go out from it by the outbox; if the model couldn't be
// written, the labels as before, so GitHub doesn't fall behind. Returns
// whether they go out from the model.
async function setState(issueNumber: number, state: SpecStatus): Promise<boolean> {
  const model = doubleWrite();
  if (model.reflects) {
    const written = state === 'blocked' ? await model.blocked(issueNumber) : await model.state(issueNumber, state);
    if (written) return true;
    log.info(`issue #${issueNumber}: el modelo no anotó el estado ${state}; pongo el label`);
    await setIssueState(issueNumber, state);
    return false;
  }

  await setIssueState(issueNumber, state);
  if (state === 'blocked') await model.blocked(issueNumber);
  await model.state(issueNumber, state);
  return false;
}

// Done, and the issue closed: by the reflection of done when the labels go
// out from the model, by ronin otherwise.
async function finish(issueNumber: number): Promise<void> {
  // Done first: closed while still in-progress, finishClosedIssues would take it too.
  if (await setState(issueNumber, 'done')) return;
  await closeIssueCompleted(issueNumber).catch((error) => log.error(`issue #${issueNumber}: no se pudo cerrar`, error));
}

// One more attempt on a slice's PR (its ronin:attempts-N), and the same in
// the model; returns the attempts.
async function countAttempt(issueNumber: number, prNumber: number): Promise<number> {
  const attempts = await incrementAttemptCount(prNumber);
  await doubleWrite().changeAttempts(issueNumber, prNumber, attempts);
  return attempts;
}

// One attempt back: it didn't get to run (claude out of quota).
async function uncountAttempt(issueNumber: number, prNumber: number): Promise<void> {
  const attempts = await decrementAttemptCount(prNumber);
  await doubleWrite().changeAttempts(issueNumber, prNumber, attempts);
}

// Claims the issue for this runner, and says so in the model.
async function claim(issueNumber: number): Promise<boolean> {
  const claimed = await tryClaim(issueNumber);
  if (claimed) await doubleWrite().runner(issueNumber, config.runnerId);
  return claimed;
}

// Exported for direct unit testing — otherwise only reachable through
// discoverAssignedSpecs, which needs a lot of unrelated mocking to exercise.
export async function renderTrackingIssueBody(specPaths: string[]): Promise<string> {
  const template = await readFile(join(process.cwd(), 'templates/tracking-issue.md'), 'utf8');
  // rootBranchName(), not a hardcoded "main": the spec file these links
  // point at was just merged onto the active repo's own base branch, which
  // isn't "main" for every repo (see worktreeBaseRef in repo-context.ts) —
  // a hardcoded "main" here produced a 404 for any repo where it differs.
  return template.replaceAll('{{spec_links}}', specLinks(specPaths));
}

function specLinks(specPaths: string[]): string {
  const repoUrl = `https://github.com/${activeRepo().productRepo}`;
  return specPaths.map((p) => `- [${p}](${repoUrl}/blob/${rootBranchName()}/${p})`).join('\n');
}

// Prefers a file under a `specs/` subdirectory as the "primary" doc (title,
// issue naming) when a spec PR includes several .md files (e.g. contoso's
// own convention pairs a specs/<name>-design.md with plans/<name>.md) —
// falls back to the first file if nothing matches that shape.
function primarySpecPath(specPaths: string[]): string {
  return specPaths.find((p) => p.includes('/specs/')) ?? specPaths[0];
}

// The issue a /spec came from becomes the spec's own tracking issue once the
// spec is merged: its description stays as the person wrote it, with the
// spec's links added at the end (the plan adds the slices after them), and
// it closes when the last slice merges — for a portal request, that's when
// its person hears it was solved. Exported for direct unit testing.
export async function adoptSpecOrigin(origin: number, specPaths: string[]): Promise<{ number: number; url: string }> {
  const body = (await getIssueBody(origin)).trimEnd();
  await setIssueBody(origin, `${body ? `${body}\n\n` : ''}## Spec\n\n${specLinks(specPaths)}\n`);
  await addIssueLabel(origin, LABEL_MANAGED);
  return { number: origin, url: issueUrl(origin) };
}

// A directly-assigned issue (see discoverAssignedIssues below) and a spec's
// tracking issue share the exact same slice-checklist machinery; this is the
// one place that decides which agent prompt a given slice actually needs.
// LABEL_DIRECT_ISSUE (applied only by discoverAssignedIssues, never by a
// human) is what tells the two apart — see
// docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md (original
// design, since generalized from bug-only intake to any assigned issue).
// Exported for direct unit testing.
export function agentTaskFor(issue: TrackingIssue, sliceIndex: number, sliceTitle: string): AgentTask {
  return issue.labels.includes(LABEL_DIRECT_ISSUE)
    ? sliceTask({ type: 'fix-issue', issueNumber: issue.number, sliceIndex, sliceTitle })
    : sliceTask({ type: 'implement-slice', issueNumber: issue.number, sliceIndex, sliceTitle });
}

// Reads the RONIN_STATUS marker a 'fix-issue' run ends its response with
// (see its prompt in domains/slices/prompts.ts) to tell "abstained, needs a human answer"
// apart from "opened a PR normally" — the only way the supervisor finds out,
// since runAgentTask's result is otherwise opaque. Exported for direct unit
// testing.
export function needsMoreInfo(agentResult: string): boolean {
  return /RONIN_STATUS:\s*needs-info/i.test(agentResult);
}

// Discovery source: a human writes the spec as a PR against the product
// repo and assigns it to the `ronin` account (GitHub's native Assignees
// field) once it's ready to hand off — marking it ready for review (not
// draft) is the "go" signal. See docs/DESIGN.md §1.
// Returns the tracking issues successfully planned this call — same reason
// as discoverAssignedIssues's own return value: the plan task already ran
// and seeded the slice checklist by the time this returns, but this same
// tick's listTrackingIssues('in-progress') read can still miss the
// just-created issue, delaying its first slice start by a whole tick for no
// reason. See discoverAssignedIssues's doc comment.
export async function discoverAssignedSpecs(): Promise<TrackingIssue[]> {
  const started: TrackingIssue[] = [];
  const prs = await listAssignedSpecPrs();
  // Without quota the spec isn't even merged: it waits as it is, ready,
  // and starts once the plan can run (#508).
  if (prs.length && (await quotaWait())) return started;

  for (const pr of prs) {
    try {
      // Claimed on the spec PR itself before doing anything else, so a
      // failure partway through doesn't leave it silently re-picked-up
      // (or silently ignored) on a later tick.
      await setPrState(pr.number, 'in-progress');
      const specPaths = await getSpecPathsFromPr(pr.number);
      const primaryPath = primarySpecPath(specPaths);

      // Deliberately skips the approval gate mergePullRequest enforces for
      // implementation PRs — this is documentation, and the human already
      // signaled readiness: approving a spec ronin wrote, marking ready one
      // they wrote. See docs/DESIGN.md §1.
      if (pr.isDraft) await markPrReady(pr.number);
      await mergeSpecPr(pr.number);
      await fetchOriginMain();
      const title = extractTitle(await readSpecFile(primaryPath), primaryPath);

      // A /spec's: the issue it came from (its branch is ronin/<issue>/spec)
      // is the one the work goes on. A spec a person wrote gets a new one.
      const origin = issueFromSpecBranch(pr.headRefName);
      let issue: { number: number; url: string };
      if (origin !== null) issue = await adoptSpecOrigin(origin, specPaths);
      else {
        issue = await createTrackingIssue(`[spec] ${title}`, await renderTrackingIssueBody(specPaths));
      }
      // Without this, the issue stays labeled ronin:ready forever and
      // listTrackingIssues('in-progress') would never find it again.
      await setState(issue.number, 'in-progress');
      await claim(issue.number);
      await setPrState(pr.number, 'done');
      // The spec PR itself is merged and mostly done at this point — this
      // is the one place a human watching that PR (not the tracking issue)
      // finds out where the actual work moved to.
      await commentOnSpecPr(pr.number, `🚀 Started: tracked in ${issue.url}`);
      // The plan task rewrites the issue body with the real slice checklist.
      await runPlan(issue.number, specPaths, origin !== null);
      started.push({ number: issue.number, title: `[spec] ${title}`, url: issue.url, labels: [LABEL_MANAGED, LABEL_STATES['in-progress']] });
    } catch (error) {
      // A monthly spend/usage cap is transient and resolves on its own —
      // never a reason to block on a human. Leave state as-is and retry on
      // a later tick. See AgentQuotaError.
      // Cut halfway, the spec is already merged and its issue has no slices:
      // processIssue plans it again once the quota is back (#508).
      if (isQuotaWait(error)) {
        logQuotaWait(`spec PR #${pr.number}`, error);
        continue;
      }
      await notifyBlocker({
        issueUrl: prUrl(pr.number),
        reason: `Excepción no manejada procesando el spec PR: ${(error as Error).message}`,
      });
      await setPrState(pr.number, 'blocked').catch(() => {});
    }
  }
  return started;
}

// The plan of a spec: rewrites its issue's body with the slice checklist.
// Its worktree never has a PR (see stack.ts's planBranch), so unlike every
// other task type it never goes through the merge-time cleanup in
// processSlicePr — cleaned up here, right after, whatever the outcome.
// Held while the plan runs: its worktree has no PR, and the tick's
// sweepOrphanedWorktrees would otherwise take it from under it when an
// event handler is the one running this.
async function runPlan(issueNumber: number, specPaths: string[], keepBody: boolean): Promise<void> {
  const locked = await tryLockResource(issueResource(issueNumber));
  try {
    await runAgentTask(sliceTask({ type: 'plan', issueNumber, specPaths, keepBody }));
    await doubleWrite().tasks(issueNumber, () => getSlices(issueNumber));
  } finally {
    await removeWorktree(planBranch(issueNumber));
    if (locked) await unlockResource(issueResource(issueNumber));
  }
}

// The spec files a spec's issue links to (renderTrackingIssueBody,
// adoptSpecOrigin): what its plan reads when it runs again. Exported for
// direct unit testing.
export function specPathsOf(body: string): string[] {
  const blob = `https://github.com/${activeRepo().productRepo}/blob/`;
  const paths = [...body.matchAll(/\]\((https:\/\/github\.com\/[^)\s]+)\)/g)]
    .map(([, url]) => url!)
    .filter((url) => url.toLowerCase().startsWith(blob.toLowerCase()))
    .map((url) => url.slice(blob.length).split('/').slice(1).join('/'))
    .filter(Boolean);
  return [...new Set(paths)];
}

function issueUrl(issueNumber: number): string {
  return `https://github.com/${activeRepo().productRepo}/issues/${issueNumber}`;
}

// Discovery source: a human assigns any open issue to the `ronin` account
// (GitHub's native Assignees field) — same "andá" signal as a spec PR's
// assignment, but without a draft/ready step or a required label, since a
// GitHub issue has no draft state. Unlike specs, no mirror tracking issue is
// created: the issue itself becomes the tracked unit, seeded with a
// single-slice checklist so the rest of the pipeline (merge gate,
// fix-review/fix-e2e cycles) treats it exactly like a spec's tracking issue.
// Whether there's enough context to act on it is judged per-issue by the
// agent itself (see domains/slices/prompts.ts's 'fix-issue' prompt and its
// RONIN_STATUS marker, read back in tickOneRepo below) rather than gated
// here by a label. See
// docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md (original
// design, since generalized from bug-only intake to any assigned issue).
// Returns the issues successfully moved to in-progress this call — see
// tickOneRepo, which merges these into its own listTrackingIssues('in-progress')
// read instead of trusting that read alone. Needed because GitHub's
// issue-list-by-label query can lag a few seconds behind a label this same
// function just applied: without the merge, an issue assigned via webhook
// got labeled ronin:in-progress but its first slice didn't start until the
// *next* tick noticed it — silently defeating the point of reacting to the
// webhook quickly. Discovered live once the cron's reconciliation interval
// was widened (see README.md's Webhooks section) and the gap became visible.
export async function discoverAssignedIssues(): Promise<TrackingIssue[]> {
  const started: TrackingIssue[] = [];
  for (const issue of await listAssignedIssues()) {
    const one = await startIssue(issue);
    if (one) started.push(one);
  }
  return started;
}

// In personal mode (#503) ronin's account is the dev's, so an issue assigned
// to it is just the dev's: what ronin takes is what the dev delegated from
// the dashboard, a work ready in the model (items/actions.ts, Delegar).
export async function discoverDelegatedIssues(): Promise<TrackingIssue[]> {
  const db = getDb();
  if (!db) return [];

  const started: TrackingIssue[] = [];
  for (const issue of await delegatedIssues(db, activeRepo().productRepo)) {
    const one = await startIssue(issue);
    if (one) started.push(one);
  }
  return started;
}

// An issue handed to ronin, as the single slice of its own fix. Null when
// it couldn't start: it's blocked, with the reason.
async function startIssue(issue: { number: number; title: string }): Promise<TrackingIssue | null> {
  try {
    // Added first, before anything else can fail, so a partial failure
    // still leaves the issue ronin-managed (and therefore reachable via
    // listTrackingIssues once set to blocked below) instead of retried
    // forever as "not yet picked up".
    await addIssueLabel(issue.number, LABEL_MANAGED);
    await addIssueLabel(issue.number, LABEL_DIRECT_ISSUE);
    await seedSingleSlice(issue.number, `Fix — ${issue.title}`);
    await doubleWrite().tasks(issue.number, () => getSlices(issue.number));
    await setState(issue.number, 'in-progress');
    return {
      number: issue.number,
      title: issue.title,
      url: issueUrl(issue.number),
      labels: [LABEL_MANAGED, LABEL_DIRECT_ISSUE, LABEL_STATES['in-progress']],
    };
  } catch (error) {
    await notifyBlocker({
      issueUrl: issueUrl(issue.number),
      reason: `Excepción no manejada procesando el issue asignado: ${(error as Error).message}`,
    });
    await setState(issue.number, 'blocked').catch(() => {});
    return null;
  }
}

async function blockOnAttemptLimit(
  issue: TrackingIssue,
  pr: PullRequestStatus,
  limit: number,
  reason: string,
  countFn: (prNumber: number) => Promise<number> = (prNumber) => countAttempt(issue.number, prNumber),
): Promise<boolean> {
  const attempts = await countFn(pr.number);
  if (attempts <= limit) return false;

  await notifyBlocker({
    issueUrl: issue.url,
    prUrl: prUrl(pr.number),
    reason,
    excerpt: `PR #${pr.number}, ${attempts} intentos (límite ${limit})`,
  });
  await setState(issue.number, 'blocked');
  return true;
}

// Failing CI blocks on one of two things (docs/BLOCKING.md): the same
// failure coming back E2E_RETRY_LIMIT+1 times — fix-e2e isn't changing it —
// or E2E_ATTEMPT_HARD_LIMIT attempts in all, when every attempt fails a
// different way (progress, but not converging). Telling those apart takes
// the failure's signature; when the checks can't be read it falls back to
// counting attempts against E2E_RETRY_LIMIT, as before signatures existed.
//
// CI that failed only because the repo ran out of Actions minutes (#474)
// isn't a failure of the code: nothing is counted and fix-e2e doesn't run
// (followCiQuota runs those jobs again). `counted`: the signature this
// attempt was counted under, to take it back if fix-e2e doesn't get to run.
type FailingChecks = { blocked: true } | { blocked: false; outOfMinutes: true } | { blocked: false; outOfMinutes?: false; counted?: string };

async function blockOnFailingChecks(issue: TrackingIssue, pr: PullRequestStatus): Promise<FailingChecks> {
  let signature: FailureSignature | undefined;
  try {
    const failed = await getFailedChecks(pr.number);
    if (failed.length > 0 && failed.every((c) => c.outOfMinutes)) return { blocked: false, outOfMinutes: true };
    signature = failureSignature(failed);
  } catch (error) {
    log.info(`PR #${pr.number}: no se pudo leer la falla de los checks, se cuentan solo los intentos: ${(error as Error).message}`);
  }
  if (!signature) {
    const blocked = await blockOnAttemptLimit(issue, pr, config.e2eRetryLimit, 'E2E fallando persistentemente tras el límite de reintentos');
    if (blocked) observeOn(pr.number, (change) => ({ kind: 'block', reason: 'checks_failing', change }));
    return blocked ? { blocked: true } : { blocked: false };
  }

  const attempts = await countAttempt(issue.number, pr.number);
  const seen = await recordFailureSignature(pr.number, signature.hash);
  log.info(`PR #${pr.number}: falla ${signature.hash} vista ${seen} ${seen === 1 ? 'vez' : 'veces'}, intento ${attempts} — ${signature.sample}`);
  let reason: string | undefined;
  let excerpt = '';
  if (seen > config.e2eRetryLimit) {
    reason = 'La misma falla de CI se repite: fix-e2e no la está cambiando';
    excerpt = `PR #${pr.number}, la misma falla ${seen} veces (límite ${config.e2eRetryLimit}): ${signature.sample}`;
    observeOn(pr.number, (change) => ({ kind: 'block', reason: 'same_failure', change }));
  } else if (attempts > config.e2eAttemptHardLimit) {
    reason = 'E2E sin converger: cada intento falla distinto, pero se agotó el tope de intentos';
    excerpt = `PR #${pr.number}, ${attempts} intentos (tope ${config.e2eAttemptHardLimit}). Última falla: ${signature.sample}`;
    observeOn(pr.number, (change) => ({ kind: 'block', reason: 'not_converging', change }));
  }
  if (!reason) return { blocked: false, counted: signature.hash };

  await notifyBlocker({ issueUrl: issue.url, prUrl: prUrl(pr.number), reason, excerpt });
  await setState(issue.number, 'blocked');
  return { blocked: true };
}

// Bare branch name a bottom-of-stack PR's base should point at, e.g.
// "origin/main" -> "main" — this codebase always uses "origin" as the
// remote name elsewhere too (see worktree.ts).
function rootBranchName(): string {
  return (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
}

// ronin no longer rebases the bottom PR onto main: a human merges it, and
// GitHub's "Update branch" covers keeping it current when that matters.
// What's left is making sure its base is the root branch. syncMergedSlices
// retargets any dependent PR onto the merged PR's base (a manual PATCH —
// GitHub does not do this automatically, see retargetDependents). If this
// PR's base still isn't the root branch, that retarget never ran or failed:
// CI only runs against main, and a human merging it would land it on a
// now-dead branch. Retry silently, then escalate like any other "needs a
// human eventually" case. 'blocked' means the issue was just set to
// ronin:blocked by blockOnAttemptLimit.
async function bottomBaseIsRoot(issue: TrackingIssue, pr: StackedPr): Promise<'ok' | 'waiting' | 'blocked'> {
  if (pr.baseRefName === rootBranchName()) return 'ok';
  const blocked = await blockOnAttemptLimit(
    issue,
    pr,
    config.retargetRetryLimit,
    `Base del PR del fondo del stack es "${pr.baseRefName}", no "${rootBranchName()}" — el retarget automático nunca corrió`,
  );
  return blocked ? 'blocked' : 'waiting';
}

// Returns whether the issue is still in-progress: false means this PR just
// triggered blockOnAttemptLimit (issue set to ronin:blocked) and the caller
// must stop processing the rest of the stack and skip starting new work.
function logSliceOutcome(issue: TrackingIssue, pr: StackedPr, isBottom: boolean, outcome: string): void {
  log.info(`issue #${issue.number} slice ${pr.sliceIndex + 1} PR #${pr.number}${isBottom ? ' (bottom)' : ''}: ${outcome}`);
}

// The PR's body with "Part of RED-n" (or "Fixes RED-n" on the issue's last
// slice). The identifier comes from the PR itself once linked, or else from
// the Linear bot's comment on the issue; an issue without one leaves the body
// as is.
async function withLinearLinkFor(issue: TrackingIssue, pr: StackedPr): Promise<string> {
  try {
    const id = linearIdInPr(pr.body) ?? linearRefFrom((await listIssueComments(issue.number)).map((c) => ({ author: c.authorLogin, body: c.body })))?.id;
    if (!id) return pr.body;
    const slices = await getSlices(issue.number);
    return withLinearLink(pr.body, id, pr.sliceIndex === slices.length - 1);
  } catch (error) {
    log.error(`no se pudo leer el issue de Linear de #${issue.number}`, error);
    return pr.body;
  }
}

// The slice's PR in the checklist and in the model, and the footer of its
// description: what every pass does with it first, whatever it decides.
async function recordSlice(issue: TrackingIssue, pr: StackedPr): Promise<void> {
  await recordSlicePr(issue.number, pr.sliceIndex, pr.number);
  await doubleWrite().slicePr(issue.number, pr.sliceIndex, {
    number: pr.number,
    url: prUrl(pr.number),
    branch: pr.headRefName,
    draft: pr.isDraft,
    headSha: pr.headRefOid,
  });

  // Cheat sheet of commands at the bottom of every PR ronin opens — see
  // help.ts; without orders in comments, only the link to the tablero — and the line that links it to the issue's Linear issue, if it
  // has one (linear.ts). Both idempotent, and best-effort: a failed edit only
  // means the PR goes without them until the next tick, never a blocked slice.
  const bodyWithHelp = withHelpFooter(
    await withLinearLinkFor(issue, pr),
    config.githubLogin,
    config.dashboard?.url ? `${config.dashboard.url}/${activeRepo().productRepo}/pull/${pr.number}` : undefined,
    commentOrders(),
  );
  if (bodyWithHelp !== pr.body) {
    try {
      await setPullRequestBody(pr.number, bodyWithHelp);
    } catch (error) {
      log.error(`no se pudo actualizar la descripción del PR #${pr.number}`, error);
    }
  }
}

// The mentions and /fix-comments on the PR, which the tick answers before
// deciding anything about it. Returns the PR as it is after them: a run
// may have pushed.
async function answerMentions(issue: TrackingIssue, pr: StackedPr): Promise<StackedPr> {
  // The detection call itself is wrapped on purpose: a transient API failure
  // reading comments must stay local to these secondary flows, never reach
  // tick()'s catch and put the whole issue in `blocked` (which also emails a
  // human). See docs/superpowers/specs/2026-07-28-mention-review-design.md.
  // A mention — general comment or inline review-comment reply, either
  // counts — can instead carry /fix-comments: that one goes through the
  // fix-comments batch flow below, never review-request, so it isn't
  // double-processed.
  let mentions: Comment[] = [];
  let commandMentions: Comment[] = [];
  try {
    const allMentions = await findUnprocessedMentions(pr.number);
    commandMentions = allMentions.filter((m) => isFixCommentsCommand(m.body));
    // What was asked from the tablero (#446) is taken here: another process may have it.
    mentions = await claimTableroMentions(allMentions.filter((m) => !commandMentions.includes(m)));
  } catch (error) {
    log.error(`findUnprocessedMentions failed for PR #${pr.number}`, error);
  }

  // Without quota, the PR's status says until when and the mentions wait,
  // the ones from the tablero back in line (#508).
  const waiting = mentions.length > 0 || commandMentions.length > 0 ? await quotaWait() : null;
  if (waiting) {
    if (mentions.length > 0) await postQuotaWait(pr.number, waiting, { sha: pr.headRefOid });
    if (commandMentions.length > 0) await postQuotaWait(pr.number, waiting, { sha: pr.headRefOid, context: 'ronin/fix-comments' });
    await releaseTableroMentions(mentions.filter(isTableroMention).map((m) => m.id));
    mentions = [];
    commandMentions = [];
  }
  // Mentions on GitHub are only the tick's: the planner doesn't see them.
  // Without them (§8 step 4) it sees what was asked from the tablero, and
  // answering it is one more step to compare.
  if (mentions.length > 0 || commandMentions.length > 0) {
    if (commentOrders()) skipShadow(`menciones en el PR #${pr.number}`);
    else observeOn(pr.number, (change) => ({ kind: 'answer', change }));
  }

  try {
    if (mentions.length > 0) {
      await setReviewStatus(pr.number, 'pending', 'ronin está revisando el PR…');
      await runAgentTask(reviewTask({ type: 'review-request', issueNumber: issue.number, prNumber: pr.number, mentions }));
      await setReviewStatus(pr.number, 'success', 'Review posteada');

      for (const m of mentions) await (isTableroMention(m) ? settleTableroMention(m) : markProcessed(m));
      // `pr` was read before a claude -p run that can take up to 30
      // minutes and may itself push a commit, so its checks/review fields
      // can be stale now — re-read before falling through to the merge
      // decision below. Without this, an already-approved, checks-passing
      // PR that merely got mentioned would sit unmerged until whatever
      // processIssue does next (e.g. starting a brand new slice) finishes,
      // since the cron lock is single-flight — not just the usual ~5min
      // tick cadence. See docs/superpowers/specs/2026-07-28-mention-review-design.md.
      pr = { ...pr, ...(await getPullRequestStatus(pr.number)) };
    }
  } catch (error) {
    // Local failure, not the issue-wide catch in tick(): a review-request
    // that doesn't land shouldn't block the slice loop. Nothing was marked
    // done, so the next tick picks these same comments up again.
    if (isQuotaWait(error)) {
      await postQuotaWait(pr.number, error, { sha: pr.headRefOid }).catch((e) => log.error(`PR #${pr.number}: no se pudo poner el estado de la cuota`, e));
      logQuotaWait(`review-request PR #${pr.number}`, error);
      await releaseTableroMentions(mentions.filter(isTableroMention).map((m) => m.id)).catch(() => {});
    } else {
      if (mentions.length > 0) await setReviewStatus(pr.number, 'error', 'La review falló — ver logs del tick');
      log.error(`review-request failed for PR #${pr.number}`, error);
      for (const m of mentions.filter(isTableroMention)) await settleTableroMention(m, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    }
  }

  // Own try/catch, separate from review-request above: a failure here must
  // never block the mention flow it doesn't depend on, and vice versa.
  try {
    if (commandMentions.length > 0) {
      const openThreads = await listExternalOpenReviewThreads(pr.number, config.githubLogin);
      await setReviewStatus(pr.number, 'pending', 'ronin está resolviendo comentarios…', { context: 'ronin/fix-comments' });
      await runAgentTask(reviewTask({ type: 'fix-comments', issueNumber: issue.number, prNumber: pr.number, trigger: commandMentions, openThreads }));
      await setReviewStatus(pr.number, 'success', 'Comentarios atendidos', { context: 'ronin/fix-comments' });
      for (const m of commandMentions) await markProcessed(m);
      // Same staleness concern as the review-request re-read above: this run
      // can push a commit, so re-fetch before the merge decision below.
      pr = { ...pr, ...(await getPullRequestStatus(pr.number)) };
    }
  } catch (error) {
    // Not marked done on failure, so the next tick re-processes the same
    // command comment(s) — same trade-off as review-request above.
    if (isQuotaWait(error)) {
      await postQuotaWait(pr.number, error, { sha: pr.headRefOid, context: 'ronin/fix-comments' }).catch((e) =>
        log.error(`PR #${pr.number}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`fix-comments PR #${pr.number}`, error);
    } else {
      if (commandMentions.length > 0) await setReviewStatus(pr.number, 'error', 'El fix-comments falló — ver logs del tick', { context: 'ronin/fix-comments' });
      log.error(`fix-comments failed for PR #${pr.number}`, error);
    }
  }

  return pr;
}

export async function processSlicePr(issue: TrackingIssue, pr: StackedPr, isBottom: boolean, waitingTurnPrs?: number[]): Promise<boolean> {
  await recordSlice(issue, pr);

  if (pr.isDraft) {
    observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'draft', change }));
    logSliceOutcome(issue, pr, isBottom, 'draft, esperando');
    return true;
  }

  pr = await answerMentions(issue, pr);

  if (isBottom) {
    const status = await bottomBaseIsRoot(issue, pr);
    if (status === 'blocked') {
      observeOn(pr.number, (change) => ({ kind: 'block', reason: 'base_not_root', change }));
      return false;
    }
    if (status === 'waiting') {
      observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'base', change }));
      logSliceOutcome(issue, pr, isBottom, `base "${pr.baseRefName}" en vez de "${rootBranchName()}", esperando el retarget`);
      return true;
    }

    // ronin's internal review (#194), once CI is green on the head: before a
    // person's approval counts, and before auto-merge, which waits for it.
    // A failed run is logged and not retried on the same commit; the next
    // tick goes on from here. Without quota it isn't a failure: the commit
    // stays due and it runs once the quota is back (#508).
    if (pr.checksPassing && !pr.checksPending && pr.reviewDecision !== 'CHANGES_REQUESTED' && (await internalReviewDue(pr))) {
      logSliceOutcome(issue, pr, isBottom, 'checks OK, revisando su propio código');
      observeOn(pr.number, (change) => ({ kind: 'internal_review', change }));
      try {
        await runInternalReview(issue.number, pr);
      } catch (error) {
        if (isQuotaWait(error)) {
          observeQuotaCut();
          await doubleWrite().quotaWait(issue.number, error, pr.number);
          logQuotaWait(`review interna PR #${pr.number}`, error);
        } else log.error(`review interna PR #${pr.number}: falló`, error);
        return true;
      }
      // Its status wakes no webhook, and this event's auto-merge step ran
      // before it: an approved, green PR that only waited for it merges
      // now, not on the next tick.
      await sweepAutoMerge().catch((error) => log.error(`auto-merge: no se pudo revisar después de la review interna de #${pr.number}`, error));
      return true;
    }

    // ronin never merges a slice PR: the human who approved it merges it
    // whenever it suits them, and syncMergedSlices picks that up on the next
    // tick. A merge that landed minutes after the approval, on ronin's own
    // schedule, was confusing.
    if (pr.checksPassing && pr.reviewDecision === 'APPROVED') {
      observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'approved', change }));
      logSliceOutcome(issue, pr, isBottom, 'aprobado y en verde, esperando el merge de un humano');
      return true;
    }
  }

  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    if (!(await changesRequestedOnHead(pr.number))) {
      observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'old_review', change }));
      logSliceOutcome(issue, pr, isBottom, 'changes requested sobre un commit anterior, esperando re-review');
      return true;
    }

    // Without quota, no attempt is counted: it waits (#508).
    const waiting = await quotaWait();
    if (waiting) {
      await doubleWrite().quotaWait(issue.number, waiting, pr.number);
      observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'quota', change }));
      logSliceOutcome(issue, pr, isBottom, 'changes requested, esperando cuota de Claude');
      return true;
    }

    const blocked = await blockOnAttemptLimit(issue, pr, config.sliceAttemptLimit, 'Feedback de review sin converger tras el límite de intentos');
    if (blocked) {
      observeOn(pr.number, (change) => ({ kind: 'block', reason: 'review_not_converging', change }));
      return false;
    }
    observeOn(pr.number, (change) => ({ kind: 'fix_review', change }));
    logSliceOutcome(issue, pr, isBottom, 'changes requested, disparando fix-review');
    const openThreads = await listExternalOpenReviewThreads(pr.number, config.githubLogin);
    try {
      await runAgentTask(reviewTask({ type: 'fix-review', issueNumber: issue.number, prNumber: pr.number, openThreads }));
    } catch (error) {
      // Cut by the quota, the attempt counted above doesn't count (#508).
      if (isQuotaWait(error)) {
        await uncountAttempt(issue.number, pr.number).catch((e) =>
          log.info(`PR #${pr.number}: no se pudo descontar el intento (${(e as Error).message.split('\n')[0]})`),
        );
        await doubleWrite().quotaWait(issue.number, error, pr.number);
      }
      throw error;
    }
    return true;
  }

  // contoso's CI pipeline only runs against PRs targeting `main`; a
  // non-bottom stacked PR's base is always another slice's branch, so it
  // never gets a statusCheckRollup at all. Evaluating checksPending for it
  // would escalate forever on a state that's actually just "waiting its
  // turn" — see docs/superpowers/specs/2026-07-28-bottom-only-checks-design.md.
  if (!isBottom) {
    observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'turn', change }));
    // Collapsed into one summary line per issue (see processIssue) instead of
    // logging here directly — a stack of a dozen+ slices otherwise repeats
    // this exact line every tick, drowning out anything actionable in the log.
    if (waitingTurnPrs) waitingTurnPrs.push(pr.number);
    else logSliceOutcome(issue, pr, isBottom, 'esperando su turno (no es el fondo)');
    return true;
  }

  // CI still running (queued/in-progress) reads the same as checksPassing
  // === false — wait for it instead of treating it as an actual failure, so
  // in-flight checks don't trigger a spurious fix-e2e. See final review Fix
  // 6. Uses its own counter/limit (checksPendingRetryLimit), not e2eRetryLimit
  // — per docs/BLOCKING.md, a running CI must never block on its own; this
  // is only a safety net against a workflow that structurally never triggers
  // for this slice, so it needs a much longer budget than "the agent's own
  // fix keeps failing" does. Discovered live: PR #239's Integration Tests
  // alone ran longer than e2eRetryLimit's default 2-minute budget (2 ticks
  // at the 1-tick-per-minute cron cadence), blocking the issue on nothing
  // more than CI still being in progress. Counted in local-state.ts, not as
  // a GitHub label like incrementAttemptCount — a tens-of-ticks limit would
  // otherwise mean a label swap every tick, flooding the issue's timeline.
  if (pr.checksPending) {
    const blocked = await blockOnAttemptLimit(
      issue,
      pr,
      config.checksPendingRetryLimit,
      'CI nunca reportó resultados tras el límite de reintentos',
      incrementChecksPendingCount,
    );
    observeOn(pr.number, (change) =>
      blocked ? { kind: 'block', reason: 'checks_never_reported', change } : { kind: 'wait', reason: 'checks_running', change },
    );
    if (!blocked) logSliceOutcome(issue, pr, isBottom, 'checks pendientes, esperando');
    return !blocked;
  }

  // Checks concluded this tick, pass or fail — clear the pending counter so
  // a slow-but-legitimate run doesn't leave debt that costs a later,
  // unrelated pending wait on this same PR its own budget.
  await resetChecksPendingCount(pr.number);

  if (!pr.checksPassing) {
    // Without quota, nothing is counted, not even the failure's signature:
    // it waits (#508). Minutes of Actions are another matter (below).
    const waiting = await quotaWait();
    if (waiting) {
      await doubleWrite().quotaWait(issue.number, waiting, pr.number);
      observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'quota', change }));
      logSliceOutcome(issue, pr, isBottom, 'checks fallando, esperando cuota de Claude');
      return true;
    }

    const failing = await blockOnFailingChecks(issue, pr);
    if (failing.blocked) return false;
    if (failing.outOfMinutes) {
      observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'actions_minutes', change }));
      logSliceOutcome(issue, pr, isBottom, 'checks fallando por los minutos de Actions, esperando a que vuelvan a correr');
      return true;
    }
    observeOn(pr.number, (change) => ({ kind: 'fix_checks', change, signature: failing.counted ?? null }));
    logSliceOutcome(issue, pr, isBottom, 'checks fallando, disparando fix-e2e');
    try {
      await runAgentTask(sliceTask({ type: 'fix-e2e', issueNumber: issue.number, prNumber: pr.number }));
    } catch (error) {
      // Out of quota, fix-e2e didn't get to try: this attempt doesn't count
      // towards blocking on the same failure.
      if (isQuotaWait(error)) {
        await uncountAttempt(issue.number, pr.number).catch((e) =>
          log.info(`PR #${pr.number}: no se pudo descontar el intento (${(e as Error).message.split('\n')[0]})`),
        );
        if (failing.counted) await forgetFailureSignature(pr.number, failing.counted);
        await doubleWrite().quotaWait(issue.number, error, pr.number);
      }
      throw error;
    }
    return true;
  }

  // Checks passing, no changes requested, not yet approved: normal
  // waiting-for-review state per docs/BLOCKING.md — no action, no notification.
  observeOn(pr.number, (change) => ({ kind: 'wait', reason: 'review', change }));
  logSliceOutcome(issue, pr, isBottom, 'checks OK, esperando review');
  return true;
}

// A slice ready to start, once processIssue has confirmed nothing else in
// this issue's stack needs attention first.
interface NextSliceStart {
  issue: TrackingIssue;
  index: number;
  title: string;
  // Only for the log line's wording — how many open PRs this issue's stack
  // already has (0 for the very first slice).
  stackSize: number;
}

// Slice PRs are merged by a human (see processSlicePr), so ronin finds out
// here instead of at merge time: a slice whose PR is no longer open and was
// merged gets checked off, and any PR stacked on it moves to its base before
// bottomBaseIsRoot looks at it. Returns allPrs with those new bases. The
// merged branch's worktree goes with the next sweepOrphanedWorktrees. A PR
// closed without merging is left alone, so the empty-stack check below still
// escalates it.
async function syncMergedSlices(issue: TrackingIssue, allPrs: PullRequestStatus[]): Promise<PullRequestStatus[]> {
  const open = new Set(allPrs.map((p) => p.number));
  let prs = allPrs;
  for (const slice of await getSlices(issue.number)) {
    if (slice.checked || slice.prNumber === null || open.has(slice.prNumber)) continue;
    const merged = await getPullRequestStatus(slice.prNumber);
    if (merged.state !== 'MERGED') continue;
    await markSliceMerged(issue.number, slice.index);
    await doubleWrite().sliceMerged(issue.number, slice.index, merged.number);
    await retargetDependents(merged.headRefName, merged.baseRefName);
    prs = prs.map((p) => (p.baseRefName === merged.headRefName ? { ...p, baseRefName: merged.baseRefName } : p));
    log.info(`issue #${issue.number}: slice ${slice.index + 1} mergeada (PR #${merged.number})`);
  }
  return prs;
}

// Exported for direct unit testing — otherwise only reachable through
// tickOneRepo, which needs a lot of unrelated mocking to exercise.
export async function processIssue(issue: TrackingIssue, openPrs: PullRequestStatus[]): Promise<NextSliceStart | null> {
  const allPrs = await syncMergedSlices(issue, openPrs);
  const stack = toStackedPrs(prsForIssue(allPrs, issue.number));
  await shadowDecide(issue.number, stack, hasSpec(issue));

  if (stack.length === 0) {
    const slice = await nextUnstartedSlice(issue.number);
    if (slice) {
      return { issue, index: slice.index, title: slice.title, stackSize: 0 };
    }
    // Checklist vacío del todo (nunca se sembró): el `plan` de un spec, o el
    // seedSingleSlice de un issue asignado (ver discoverAssignedIssues), falló a mitad de
    // camino y dejó el issue con el label `ronin` puesto pero sin ninguna
    // slice en el body. Sin este chequeo, el fallthrough de abajo lo
    // confundiría con "todo mergeó" y lo marcaría done sin que se haya
    // tocado nada — un humano que reintente pasándolo de blocked a
    // in-progress nunca se enteraría. Ver final review Fix 3.
    if ((await getSlices(issue.number)).length === 0) {
      // A spec's issue whose plan didn't get to write it (the quota cut it,
      // #508): planned again, not blocked. A direct issue has no spec.
      const specPaths = issue.labels.includes(LABEL_DIRECT_ISSUE) ? [] : specPathsOf(await getIssueBody(issue.number));
      if (specPaths.length) {
        log.info(`issue #${issue.number}: sin slices y con spec, vuelvo a correr su plan`);
        observe({ kind: 'plan' });
        await runPlan(issue.number, specPaths, !issue.title.startsWith('[spec] '));
        return null;
      }
      await notifyBlocker({
        issueUrl: issue.url,
        reason: 'El checklist de slices está vacío — el seed/plan inicial nunca llegó a escribirse',
      });
      observe({ kind: 'block', reason: 'empty_checklist' });
      await setState(issue.number, 'blocked');
      return null;
    }
    // Ningún PR abierto y ninguna slice sin arrancar: o todo mergeó, o algún
    // PR se cerró sin mergear y quedó huérfano (ninguna slice más va a
    // arrancar sola porque el checklist ya tiene un número de PR anotado
    // para todas). hasRemainingSlices distingue ambos casos — si hay algo
    // sin mergear en este segundo caso, no hay forma de que el loop avance
    // solo: escala en vez de quedar en un stall silencioso para siempre.
    if (await hasRemainingSlices(issue.number)) {
      await notifyBlocker({
        issueUrl: issue.url,
        reason: 'Hay slices sin PR abierto ni mergear — probablemente una PR se cerró sin mergear',
      });
      observe({ kind: 'block', reason: 'orphan_task' });
      await setState(issue.number, 'blocked');
      return null;
    }
    log.info(`issue #${issue.number}: todas las slices mergeadas, done`);
    observe({ kind: 'finish' });
    await finish(issue.number);
    return null;
  }

  const bottom = pickBottomPr(stack)!; // stack.length >= 1 acá, chequeado arriba
  const waitingTurnPrs: number[] = [];
  for (const pr of stack) {
    const stillInProgress = await processSlicePr(issue, pr, pr.sliceIndex === bottom.sliceIndex, waitingTurnPrs);
    if (!stillInProgress) return null; // se acaba de bloquear el issue — no arrancar trabajo nuevo
  }
  if (waitingTurnPrs.length > 0) {
    log.info(`issue #${issue.number}: ${waitingTurnPrs.length} PR(s) esperando su turno (no son el fondo): ${waitingTurnPrs.map((n) => `#${n}`).join(', ')}`);
  }

  // With the stack still non-empty, starting the next slice now means it
  // gets stacked on top of the one(s) still in flight — only opt-in via
  // ronin:stack-prs. Without the label, the default is sequential: wait for
  // the stack to empty out (the top branch above, stack.length === 0) before
  // starting anything new.
  if (!issue.labels.includes(LABEL_STACK_PRS)) return null;

  const nextUnstarted = await nextUnstartedSlice(issue.number);
  if (nextUnstarted) {
    return { issue, index: nextUnstarted.index, title: nextUnstarted.title, stackSize: stack.length };
  }
  return null;
}

// Whether the issue comes from a spec whose plan can run again: a direct
// issue has none.
function hasSpec(issue: TrackingIssue): () => Promise<boolean> {
  return async () => !issue.labels.includes(LABEL_DIRECT_ISSUE) && specPathsOf(await getIssueBody(issue.number)).length > 0;
}

// Why the planner blocks, in the words the tick uses for each case
// (docs/BLOCKING.md).
function blockReason(reason: BlockReason, pr: StackedPr | null): string {
  switch (reason) {
    case 'empty_checklist':
      return 'El checklist de slices está vacío — el seed/plan inicial nunca llegó a escribirse';
    case 'orphan_task':
      return 'Hay slices sin PR abierto ni mergear — probablemente una PR se cerró sin mergear';
    case 'base_not_root':
      return `Base del PR del fondo del stack es "${pr?.baseRefName ?? '?'}", no "${rootBranchName()}" — el retarget automático nunca corrió`;
    case 'review_not_converging':
      return 'Feedback de review sin converger tras el límite de intentos';
    case 'checks_never_reported':
      return 'CI nunca reportó resultados tras el límite de reintentos';
    case 'checks_failing':
      return 'E2E fallando persistentemente tras el límite de reintentos';
    case 'same_failure':
      return 'La misma falla de CI se repite: fix-e2e no la está cambiando';
    case 'not_converging':
      return 'E2E sin converger: cada intento falla distinto, pero se agotó el tope de intentos';
  }
}

// The issue's pass with the planner deciding (#501, S3 step 3,
// `"model": { "decide": true }`). First what happened outside: merged
// slices and the stack's PRs in the checklist and the model. With orders
// in comments, their mentions too, which the tick answers. Then the planner
// reads the model and decides, and domains/planner/execute.ts carries it
// out with the same writes the tick makes, which also write the model.
//
// Without orders in comments (§8 step 4) what's asked on a PR comes only
// from the tablero, and the planner sees it: it answers that first, and
// then reads and decides again, as the tick reads the PR again after
// answering. A mention on GitHub only gets its answer, here.
export async function planIssue(issue: TrackingIssue, openPrs: PullRequestStatus[]): Promise<void> {
  const orders = commentOrders();
  const allPrs = await syncMergedSlices(issue, openPrs);
  const prs = new Map<number, StackedPr>();
  for (const stacked of toStackedPrs(prsForIssue(allPrs, issue.number))) {
    await recordSlice(issue, stacked);
    if (!orders && !stacked.isDraft)
      await answerPrMentions(stacked.number).catch((error) => log.error(`PR #${stacked.number}: no se pudieron contestar las menciones`, error));
    prs.set(stacked.number, stacked.isDraft || !orders ? stacked : await answerMentions(issue, stacked));
  }

  let planned = await planWork(plannerDeps(hasSpec(issue), { requests: !orders }), issue.number);
  if (!planned) {
    log.info(`issue #${issue.number}: el modelo todavía no lo tiene; el planificador lo toma en la próxima pasada`);
    return;
  }
  log.info(`issue #${issue.number}: el planificador decide ${planned.actions.map(describeAction).join(', ') || 'nada'}`);

  const numberOf = (change: string) => {
    const number = planned!.numbers.get(change);
    if (number === undefined) throw new Error(`el planificador nombró ${change}, que no está entre los cambios abiertos de #${issue.number}`);
    return number;
  };
  const prOf = async (change: string): Promise<StackedPr> => {
    const number = numberOf(change);
    const known = prs.get(number);
    if (known) return known;
    const status = await getPullRequestStatus(number);
    return { ...status, sliceIndex: sliceIndexFromBranch(status.headRefName) ?? 0 };
  };

  const effects: Effects = {
    startTask: async (position) => {
      const slice = (await getSlices(issue.number)).find((s) => s.index === position - 1);
      if (!slice) throw new Error(`issue #${issue.number}: el checklist no tiene la slice ${position}`);
      log.info(`issue #${issue.number}: arrancando slice ${position} (${slice.title})`);
      await startSlice(issue, slice.index, slice.title);
    },
    plan: async () => {
      log.info(`issue #${issue.number}: sin slices y con spec, vuelvo a correr su plan`);
      await runPlan(issue.number, specPathsOf(await getIssueBody(issue.number)), !issue.title.startsWith('[spec] '));
    },
    finish: async () => {
      log.info(`issue #${issue.number}: todas las slices mergeadas, done`);
      await finish(issue.number);
    },
    block: async (reason, change) => {
      const pr = change ? await prOf(change) : null;
      await notifyBlocker({
        issueUrl: issue.url,
        ...(pr ? { prUrl: prUrl(pr.number), excerpt: `PR #${pr.number}` } : {}),
        reason: blockReason(reason, pr),
      });
      await setState(issue.number, 'blocked');
    },
    internalReview: async (change) => {
      const pr = await prOf(change);
      try {
        await runInternalReview(issue.number, pr);
      } catch (error) {
        if (isQuotaWait(error)) {
          await doubleWrite().quotaWait(issue.number, error, pr.number);
          logQuotaWait(`review interna PR #${pr.number}`, error);
        } else log.error(`review interna PR #${pr.number}: falló`, error);
        return;
      }
      await sweepAutoMerge().catch((error) => log.error(`auto-merge: no se pudo revisar después de la review interna de #${pr.number}`, error));
    },
    fixReview: async (change) => {
      const number = numberOf(change);
      const openThreads = await listExternalOpenReviewThreads(number, config.githubLogin);
      await onPr(issue.number, number, () => runAgentTask(reviewTask({ type: 'fix-review', issueNumber: issue.number, prNumber: number, openThreads })));
    },
    fixChecks: async (change) => {
      const number = numberOf(change);
      await onPr(issue.number, number, () => runAgentTask(sliceTask({ type: 'fix-e2e', issueNumber: issue.number, prNumber: number })));
    },
    // As the tick answers them: its status on the PR, the run, and the PR read again.
    answer: async (change) => {
      const pr = await prOf(change);
      prs.set(pr.number, await answerMentions(issue, pr));
    },
    count: async (change, what) => {
      if (what === 'attempts') await countAttempt(issue.number, numberOf(change));
      else await incrementChecksPendingCount(numberOf(change));
    },
    uncount: async (change) => {
      await uncountAttempt(issue.number, numberOf(change)).catch((e) =>
        log.info(`${change}: no se pudo descontar el intento (${(e as Error).message.split('\n')[0]})`),
      );
    },
    recordFailure: async (change, signature) => void (await recordFailureSignature(numberOf(change), signature)),
    forgetFailure: (change, signature) => forgetFailureSignature(numberOf(change), signature),
    resetChecksPending: (change) => resetChecksPendingCount(numberOf(change)),
    waitQuota: async (change) => {
      const waiting = await quotaWait();
      if (waiting) await doubleWrite().quotaWait(issue.number, waiting, change ? numberOf(change) : undefined);
    },
    isQuotaCut: isQuotaWait,
  };
  await execute(planned.snapshot, planned.actions, effects);
  if (!planned.actions.some((a) => a.kind === 'answer')) return;

  // Answered: the rest, with the PRs as they are now.
  planned = await planWork(plannerDeps(hasSpec(issue), { requests: false }), issue.number);
  if (!planned) return;
  log.info(`issue #${issue.number}: el planificador decide ${planned.actions.map(describeAction).join(', ') || 'nada'}`);
  await execute(planned.snapshot, planned.actions, effects);
}

// An agent's run on a PR of the issue: cut by the quota, the work's block
// in the model names the PR. The error goes on to the caller.
async function onPr(issueNumber: number, prNumber: number, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (isQuotaWait(error)) await doubleWrite().quotaWait(issueNumber, error, prNumber);
    throw error;
  }
}

// Shared error handling for a unit of per-issue work: transient Claude quota
// retries forever, any other unhandled exception counts against
// issueErrorRetryLimit before escalating to a human block. Used by both
// passes in tick() below so neither has to duplicate this policy.
//
// The limit counts errors in a row: a step that goes through resets the
// counter, so errors days apart never add up to a block.
export async function runIssueStep(issue: TrackingIssue, step: () => Promise<void>): Promise<void> {
  try {
    await step();
    const attempts = attemptCountFromLabels(issue.labels);
    if (attempts > 0) {
      await resetAttemptCount(issue.number, attempts)
        .then(() => doubleWrite().attempts(issue.number, 0))
        .catch((error) => log.info(`issue #${issue.number}: no se pudo reiniciar el contador de errores (${(error as Error).message.split('\n')[0]})`));
    }
  } catch (error) {
    // A monthly spend/usage cap is transient and resolves on its own —
    // skip this issue for this tick instead of blocking it on a human;
    // quota comes back and a later tick picks up where this left off.
    if (isQuotaWait(error)) {
      observeQuotaCut();
      await doubleWrite().quotaWait(issue.number, error);
      logQuotaWait(`issue #${issue.number}`, error);
    } else if (isTransientGhError(error)) {
      skipShadow('GitHub falló a mitad de camino');
      // Same for GitHub or the network failing for a moment: not counted.
      log.info(
        `issue #${issue.number}: GitHub falló de forma pasajera (${(error as Error).message.split('\n').slice(0, 2).join(' — ')}), reintentando en un tick posterior`,
      );
    } else {
      skipShadow('un error cortó la pasada');
      const reason = `Excepción no manejada procesando el issue: ${(error as Error).message}`;
      // This escalation path itself calls gh (incrementAttemptCount,
      // notifyBlocker, setIssueState), and gh can fail transiently too (e.g.
      // a bare HTTP 499 from `gh issue view` — a client-closed-request-style
      // network blip, not a real API error). Without this try/catch, that
      // second failure went unhandled here, escaped this function, and
      // escaped the uncaught `for` loop in tick() below — aborting the
      // entire tick (every other in-progress issue skipped that cycle) over
      // one transient network hiccup. Discovered live. Same treatment as
      // AgentQuotaError above: log and let the next tick retry: it'll
      // re-run step() from scratch, so this issue isn't stuck either way.
      try {
        const attempts = await incrementAttemptCount(issue.number);
        await doubleWrite().attempts(issue.number, attempts);
        if (attempts <= config.issueErrorRetryLimit) {
          log.info(`issue #${issue.number}: ${reason} (intento ${attempts}/${config.issueErrorRetryLimit}, reintentando en un tick posterior)`);
        } else {
          await notifyBlocker({ issueUrl: issue.url, reason });
          await setState(issue.number, 'blocked');
        }
      } catch (escalationError) {
        log.info(
          `issue #${issue.number}: ${reason} (además falló el manejo de la excepción: ${(escalationError as Error).message}; reintentando en un tick posterior)`,
        );
      }
    }
  }
  if (await releaseIfNoLongerInProgress(issue.number)) await doubleWrite().runner(issue.number, null);
}

// One PR's review is fully independent of every other's and of the
// issue-tracking loop above — a failure here must never reach tick()'s
// outer catch (which would mark an unrelated issue `blocked` and email a
// human) nor stop the rest of this tick's candidates. See
// docs/superpowers/specs/2026-08-20-external-pr-review-design.md.
export async function processExternalReviewCandidate(candidate: ReviewCandidate): Promise<void> {
  // Without quota: pending, saying until when, and the next pass tries again (#508).
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(candidate.prNumber, waiting, { sha: candidate.headSha }).catch((e) =>
      log.error(`PR #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
    );
    return;
  }

  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está revisando el PR…', { sha: candidate.headSha });
    // The agent only writes findings.json; validating and publishing it
    // happens in domains/review/publish.ts. See
    // docs/DESIGN.md §4.1.
    await runExternalReview(candidate);
    await setReviewStatus(candidate.prNumber, 'success', 'Review posteada', { sha: candidate.headSha });
    await setLastReviewedSha(candidate.prNumber, candidate.headSha);
    // Only after a successful run: not being marked done is what makes
    // findUnprocessedMentions treat these same comments as unprocessed and
    // retry them on the next tick — same reasoning as processSlicePr's own
    // loop above.
    for (const m of candidate.mentions) await markProcessed(m);
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error, { sha: candidate.headSha }).catch((e) =>
        log.error(`PR #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`external-review PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'La review falló — ver logs del tick', { sha: candidate.headSha });
    log.error(`external-review failed for PR #${candidate.prNumber}`, error);
    // No SHA recorded → the next tick treats this PR as still unreviewed.
  }
}

// Counterpart to processExternalReviewCandidate for the trust-gated write
// path — see docs/superpowers/specs/2026-08-22-trusted-external-fix-comments-design.md.
// Same isolation rationale: a failure here must never reach tick()'s outer
// catch, and must never block review of any other candidate this tick.
export async function processTrustedFixCandidate(candidate: TrustedFixCandidate): Promise<void> {
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(candidate.prNumber, waiting, { context: 'ronin/fix-comments' }).catch((e) =>
      log.error(`PR #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
    );
    return;
  }

  // One asked from the tablero (#446) is taken here: another process may have it.
  const trigger = await claimTableroMentions(candidate.trigger);
  if (!trigger.length) return;
  candidate = { ...candidate, trigger };
  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está resolviendo comentarios…', { context: 'ronin/fix-comments' });
    await runAgentTask(
      reviewTask({
        type: 'fix-comments-external',
        prNumber: candidate.prNumber,
        headRefName: candidate.headRefName,
        trigger: candidate.trigger,
        openThreads: candidate.openThreads,
      }),
    );
    await setReviewStatus(candidate.prNumber, 'success', 'Comentarios atendidos', { context: 'ronin/fix-comments' });
    // Only after a successful run — same reasoning as processSlicePr's own
    // loop: not being marked done is what makes
    // findTrustedFixCommentsCommand treat this comment as unprocessed and
    // retry it on the next tick.
    for (const m of candidate.trigger) await (isTableroMention(m) ? settleTableroMention(m) : markProcessed(m));
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error, { context: 'ronin/fix-comments' }).catch((e) =>
        log.error(`PR #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
      );
      await releaseTableroMentions(candidate.trigger.filter(isTableroMention).map((m) => m.id)).catch(() => {});
      logQuotaWait(`fix-comments-external PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'El fix-comments falló — ver logs del tick', { context: 'ronin/fix-comments' });
    for (const m of candidate.trigger.filter(isTableroMention))
      await settleTableroMention(m, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    log.error(`fix-comments-external failed for PR #${candidate.prNumber}`, error);
  }
}

// Mentions inside review threads of a non-fork PR ronin didn't open — each
// one is handled in its own thread. Same isolation as
// processTrustedFixCandidate, and the same retry: not marked done on failure.
export async function processThreadMentionCandidate(candidate: ThreadMentionCandidate): Promise<void> {
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(candidate.prNumber, waiting, { context: 'ronin/thread-reply' }).catch((e) =>
      log.error(`PR #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
    );
    return;
  }

  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está atendiendo comentarios…', { context: 'ronin/thread-reply' });
    await runAgentTask(
      reviewTask({
        type: 'thread-reply-external',
        prNumber: candidate.prNumber,
        headRefName: candidate.headRefName,
        mentions: candidate.mentions,
      }),
    );
    await setReviewStatus(candidate.prNumber, 'success', 'Comentarios atendidos', { context: 'ronin/thread-reply' });
    for (const m of candidate.mentions) await markProcessed(m);
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error, { context: 'ronin/thread-reply' }).catch((e) =>
        log.error(`PR #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`thread-reply-external PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'La respuesta en el hilo falló — ver logs del tick', { context: 'ronin/thread-reply' });
    log.error(`thread-reply-external failed for PR #${candidate.prNumber}`, error);
  }
}

// Deliberately its own exported function, called before (and independently
// of) the ronin-PR loop: external review shares nothing with that flow, so a
// transient `listAllOpenRoninPrs` failure — which returns early from the
// issue pipeline — must not silently skip external review for the whole
// tick. See final review Fix 4.
export async function externalReviewJobs(only?: number[]): Promise<TickJob[]> {
  let reviewCandidates: ReviewCandidate[];
  let trustedFixCandidates: TrustedFixCandidate[];
  let threadMentionCandidates: ThreadMentionCandidate[];
  try {
    ({ reviewCandidates, trustedFixCandidates, threadMentionCandidates } = await findPrsNeedingReview(only));
  } catch (error) {
    log.info(`tick: findPrsNeedingReview falló, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
  return [
    ...trustedFixCandidates.map((c) => prJob('fix-comments-external', c.prNumber, () => processTrustedFixCandidate(c))),
    ...threadMentionCandidates.map((c) => prJob('thread-reply-external', c.prNumber, () => processThreadMentionCandidate(c))),
    ...reviewCandidates.map((c) => prJob('external-review', c.prNumber, () => processExternalReviewCandidate(c))),
  ];
}

// Mentions on the open PR of a spec ronin wrote (#241, domains/slices/spec-revise.ts).
// Uses the run's list of ronin's PRs when it has one. Same isolation as the
// other flows: a failed discovery only leaves its own jobs out.
export async function specRevisionJobs(allPrs: PullRequestStatus[] | null, only?: number[]): Promise<TickJob[]> {
  try {
    const candidates = await findSpecRevisionCandidates(allPrs ?? (await listAllOpenRoninPrs()), only);
    return candidates.map((c) => ({
      ...prJob('revise-spec', c.prNumber, () => processSpecRevision(c)),
      resources: [prResource(c.prNumber), issueResource(c.issueNumber)],
    }));
  } catch (error) {
    log.info(`tick: no se pudieron buscar los comentarios en PRs de spec, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
}

export async function runExternalReviews(): Promise<void> {
  await runJobs(byPriority(await externalReviewJobs()), concurrencyFor(), JOB_CAPS);
}

// A /spike is fully independent of every other flow this tick runs — a
// failure here must never reach tick()'s outer catch (which would mark an
// unrelated issue `blocked` and email a human) nor block any other
// candidate. Same isolation rationale as processExternalReviewCandidate.
export async function processSpikeCandidate(candidate: SpikeCandidate): Promise<void> {
  // One asked from the tablero (#446) is taken here: another process may have it.
  const trigger = await claimTableroMentions(candidate.trigger);
  if (!trigger.length) return;
  candidate = { ...candidate, trigger };
  try {
    await runAgentTask(
      commandTask({
        type: 'spike',
        issueNumber: candidate.issueNumber,
        appName: candidate.appName,
        instruction: candidate.instruction,
        trigger: candidate.trigger,
      }),
    );
    // Only after a successful run — not being marked done is what makes
    // findTrustedSpikeCommand treat this same comment as unprocessed and
    // retry it on a later tick, same reasoning as every other command
    // trigger in this file.
    for (const m of candidate.trigger) await (isTableroMention(m) ? settleTableroMention(m) : markProcessed(m));
  } catch (error) {
    if (isQuotaWait(error)) {
      // Waits as it was asked: the next pass takes it again (#508).
      logQuotaWait(`spike issue #${candidate.issueNumber}`, error);
      await releaseTableroMentions(candidate.trigger.filter(isTableroMention).map((m) => m.id)).catch(() => {});
    } else {
      log.error(`spike falló para issue #${candidate.issueNumber}`, error);
      for (const m of candidate.trigger.filter(isTableroMention))
        await settleTableroMention(m, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    }
  } finally {
    // 'spike' never opens a PR (see domains/commands/prompts.ts) so it never goes through
    // the merge-time worktree cleanup below — same reasoning as
    // discoverAssignedSpecs's own cleanup of planBranch.
    await removeWorktree(spikeBranch(candidate.issueNumber)).catch(() => {});
  }
}

// Deliberately its own exported function, called before (and independently
// of) the ronin-PR loop — same reasoning as runExternalReviews: a transient
// listOpenUnmanagedIssues failure must not silently skip every other flow
// this tick.
export async function spikeJobs(only?: number[]): Promise<TickJob[]> {
  let candidates: SpikeCandidate[];
  let explores: ExploreCandidate[];
  let specs: SpecCandidate[];
  let prototypes: PrototypeCandidate[];
  try {
    ({ spikes: candidates, explores, specs, prototypes } = await findIssueCommands(only));
  } catch (error) {
    log.info(`tick: findIssueCommands falló, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
  return [
    ...candidates.map((c) => issueJob('spike', c.issueNumber, () => processSpikeCandidate(c))),
    ...specs.map((c) => issueJob('spec', c.issueNumber, () => processSpecCandidate(c))),
    ...explores.slice(0, 1).map((c) => issueJob('explore-launch', c.issueNumber, () => launchExploreCandidate(c))),
    ...prototypes.map((c) => issueJob('prototype-launch', c.issueNumber, () => launchPrototypeCandidate(c))),
  ];
}

// A /prototype never runs inside the tick: it brings a whole app up. Its
// worker waits for the per-repo prototype lock itself (shared with the
// portal's), so it's launched right away; what asked for it is marked
// taken once it is, which keeps the next tick from launching it again. A
// launch that fails isn't, and is retried.
export async function launchPrototypeCandidate(candidate: PrototypeCandidate): Promise<void> {
  // Asked from the tablero (#446): taken here, answered by the worker.
  const trigger = await claimTableroMentions(candidate.trigger);
  if (!trigger.length) return;
  const commands = trigger.filter(isTableroMention).map((c) => c.id);
  const comments = trigger.filter((c) => !isTableroMention(c));
  try {
    launchPrototypeWorker({
      repo: activeRepo().productRepo,
      issueNumber: candidate.issueNumber,
      appName: candidate.appName,
      ...(candidate.instruction ? { instruction: candidate.instruction } : {}),
      trigger: { commentIds: comments.map((c) => c.id), ...(commands.length ? { commands } : {}) },
    });
    for (const m of comments) await markProcessed(m);
  } catch (error) {
    log.error(`issue #${candidate.issueNumber}: no se pudo lanzar el prototipo`, error);
    await releaseTableroMentions(commands);
  }
}

// An /explore never runs inside the tick: it can take an hour, and the tick
// is single-flight. It starts a separate worker process (see
// domains/explorations/flow.ts) — one per repo at a time; while one runs, the next
// command waits for a later tick (not marked done, so it's picked up again).
export async function launchExploreCandidate(candidate: ExploreCandidate): Promise<void> {
  if (await exploreWorkerBusy()) {
    log.info(`issue #${candidate.issueNumber}: /explore esperando, ya hay una exploración corriendo en este repo`);
    return;
  }
  // Asked from the tablero (#446): taken here, answered there by the worker.
  const trigger = await claimTableroMentions(candidate.trigger);
  if (!trigger.length) return;
  const commands = trigger.filter(isTableroMention).map((c) => c.id);
  launchExploreWorker({
    repo: activeRepo().productRepo,
    appName: candidate.appName,
    ...(candidate.maxFunctions ? { maxFunctions: candidate.maxFunctions } : {}),
    trigger: {
      issueNumber: candidate.issueNumber,
      commentIds: trigger.filter((c) => !isTableroMention(c)).map((c) => c.id),
      ...(commands.length ? { commands } : {}),
    },
  });
}

// The open exploration PR: reviewers' comments on findings applied (and
// after images redone by the worker), merged into issues once approved — see
// domains/explorations/flow.ts's processExplorationPr. Each PR isolated like every
// other flow here.
export async function explorationPrJobs(): Promise<TickJob[]> {
  let prs;
  try {
    prs = await explorationPrs();
  } catch (error) {
    log.info(`tick: explorationPrs falló, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
  return prs.map((pr) =>
    prJob('exploration-pr', pr.number, () => processExplorationPr(pr).catch((error) => log.error(`exploración: PR #${pr.number} falló`, error))),
  );
}

export async function runSpikes(): Promise<void> {
  await runJobs(byPriority(await spikeJobs()), concurrencyFor(), JOB_CAPS);
}

// Each release's entry in Novedades (#462), written by the write-update run
// and announced once its deploy is live. The release webhook runs it right
// away; the tick, for what it missed.
export async function updateJobs(): Promise<TickJob[]> {
  let records: DeployRecord[];
  try {
    records = await updatesToWrite();
  } catch (error) {
    log.info(`tick: no se pudieron buscar las novedades por escribir, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
  return records.map((record) => ({ kind: 'update', label: record.tag, lock: `update-${record.tag}`, resources: ['updates'], run: () => writeUpdate(record) }));
}

// Per-kind limits inside a tick's single job pool (concurrencyFor()
// overall): external reviews are the heaviest run on the account's quota —
// three at once once exhausted its session limit.
const JOB_CAPS: Record<string, number> = {
  get 'external-review'() {
    return config.externalReviewConcurrency;
  },
  // Both write the same week's exploration checkout.
  'exploration-pr': 1,
  'explore-launch': 1,
};

// A unit of a run's work and what it touches. `lock` is held while it runs
// (locks.ts): the cron tick and an event handler never work on the same
// issue or PR at once — whoever comes second skips it (the tick) or already
// waited for it (a handler, see runScoped). `resources` is what an event's
// Scope is matched against.
export interface TickJob extends Job {
  lock: string;
  resources: string[];
}

function prJob(kind: string, prNumber: number, run: () => Promise<void>): TickJob {
  return { kind, label: `PR #${prNumber}`, lock: prResource(prNumber), resources: [prResource(prNumber)], run };
}

function issueJob(kind: string, issueNumber: number, run: () => Promise<void>): TickJob {
  return { kind, label: `issue #${issueNumber}`, lock: issueResource(issueNumber), resources: [issueResource(issueNumber)], run };
}

// Jobs that never run an agent — they answer, launch a worker or apply a
// label — so they don't take a slot of the quota, and never wait behind
// three long `claude -p` runs to answer a /help.
const NO_SLOT_KINDS = new Set(['pr-commands', 'idle-commands', 'explore-launch', 'prototype-launch']);

// The job as it runs: holding its lock, then a slot of the runner-wide
// quota (shared with every other process, see locks.ts's withSlots) — the
// same limits runJobs keeps inside this one.
function guarded(job: TickJob): Job {
  return {
    kind: job.kind,
    label: job.label,
    ...(job.priority !== undefined ? { priority: job.priority } : {}),
    run: async () => {
      const work = NO_SLOT_KINDS.has(job.kind)
        ? job.run
        : () => withSlots(job.kind, concurrencyFor(), JOB_CAPS, job.run, job.label, job.priority ?? priorityOf(job.kind));
      const ran = await withResourceLock(job.lock, 'skip', work);
      if (!ran) log.info(`${job.kind} ${job.label}: ya lo está atendiendo otro proceso, se salta`);
    },
  };
}

// One job per in-progress issue: its whole pipeline (fixes, then a possible
// new-slice start) as one unit, holding the issue — and with it every PR of
// its stack.
function issueJobs(inProgress: TrackingIssue[], allPrs: PullRequestStatus[]): TickJob[] {
  return inProgress.map((issue) => ({
    kind: 'issue',
    label: `#${issue.number}`,
    // Ahead when one of its PRs waits on ronin for a person (#508).
    priority: issueJobPriority(prsForIssue(allPrs, issue.number)),
    lock: issueResource(issue.number),
    resources: [issueResource(issue.number), ...prsForIssue(allPrs, issue.number).map((pr) => prResource(pr.number))],
    run: async () => {
      if (!(await claim(issue.number))) return; // another runner already owns this one
      await inShadow(issue.number, () =>
        runIssueStep(issue, async () => {
          // The planner decides and acts for this repo (#501).
          if (safeDecideOn()) return planIssue(issue, allPrs);

          const next = await processIssue(issue, allPrs);
          if (!next) return;
          const context = next.stackSize === 0 ? 'sin PRs abiertos' : `stack de ${next.stackSize} PR(s) abierto(s)`;
          log.info(`issue #${next.issue.number}: ${context}, arrancando slice ${next.index + 1} (${next.title})`);
          observe({ kind: 'start_task', position: next.index + 1 });
          await startSlice(next.issue, next.index, next.title);
        }),
      );
    },
  }));
}

// Runs the slice's task. fix-issue is the only task type that may
// legitimately abstain (issue lacks enough context — see its prompt in
// domains/slices/prompts.ts) and end without opening a PR. Without the block
// below, the issue would stay labeled ronin:in-progress forever and get
// retried, unattended, every single tick — see the discoverAssignedIssues
// design note.
async function startSlice(issue: TrackingIssue, index: number, title: string): Promise<void> {
  const task = agentTaskFor(issue, index, title);
  const result = await runAgentTask(task);
  if (task.type !== 'fix-issue' || !needsMoreInfo(result)) return;

  // What it needs is on the issue: its questions, or what it reported when it
  // stopped without asking (agent-task.ts's needsInfoWithoutQuestions). The
  // notice first, as every block: its record is the block's reason in the
  // model (#501).
  await notifyBlocker({
    issueUrl: issue.url,
    reason: 'ronin necesita información para seguir con este issue',
    excerpt: 'Lo que falta está en el issue: respóndelo ahí.',
  });
  await setState(issue.number, 'blocked');
}

function safeDecideOn(): boolean {
  try {
    return decideOn(activeRepo());
  } catch {
    return false;
  }
}

// The labels are the model's reflection (#501, §8 step 3).
function safeReflectOn(): boolean {
  try {
    return reflectOn(activeRepo());
  } catch {
    return false;
  }
}

// What a person did in the tracker since the last pass (domains/model/ingest.ts).
async function ingestOutside(): Promise<void> {
  const db = getDb();
  const repo = activeRepo().productRepo;
  const connectionId = db ? await issuesConnectionOf(db, repo) : null;
  if (!db || !connectionId) return;

  const issues = await connectionRegistry().resolve(connectionId, 'issues');
  const { read, applied } = await ingestTracker({ db, repo, issues });
  if (applied > 0) log.info(`modelo: ${applied} de ${read} issue(s) cambiados afuera, anotados`);
}

// The issues in progress: from the model when the labels are its
// reflection, with their labels (issue-fix, stack-prs) from GitHub.
async function inProgressIssues(): Promise<TrackingIssue[]> {
  const db = getDb();
  if (!safeReflectOn() || !db) return listTrackingIssues('in-progress');

  const working = await workingIssues(db, activeRepo().productRepo);
  return (await listManagedIssues()).filter((issue) => working.has(issue.number));
}

// A slice PR is only processed while its issue is in progress, and that's
// where its mentions are read. Once the issue is blocked (or done with a PR
// left open), nothing read them: a /preview on Contoso/contoso#367, whose
// issue a transient gh error had blocked, went unanswered. Commands don't
// depend on the issue — findUnprocessedMentions answers /help and typos,
// launches /preview and applies /auto-merge on its own — so they're handled
// here for those PRs. A request in plain words waits for the issue to be
// back in progress, as before.
export function idleCommandJobs(allPrs: PullRequestStatus[], inProgress: TrackingIssue[]): TickJob[] {
  const active = new Set(inProgress.map((issue) => issue.number));
  return allPrs.flatMap((pr) => {
    const issue = issueFromSliceBranch(pr.headRefName);
    if (issue === null || active.has(issue)) return [];
    return [
      {
        ...prJob('idle-commands', pr.number, async () => {
          await findUnprocessedMentions(pr.number).catch((error) =>
            log.error(`PR #${pr.number}: no se pudieron leer los comandos (issue #${issue} no está en curso)`, error),
          );
        }),
        resources: [prResource(pr.number), issueResource(issue)],
      },
    ];
  });
}

// A command on a PR (help, /preview, /resolve-conflicts, /auto-merge — see
// apps/api/webhooks/events.ts), straight to what answers it: findUnprocessedMentions,
// nothing else. Any plain-words mention it leaves is picked up by its usual
// flow; mentions.ts's claimComment keeps the two from answering one twice.
function commandJob(prNumber: number): TickJob {
  return prJob('pr-commands', prNumber, async () => {
    await findUnprocessedMentions(prNumber).catch((error) => log.error(`PR #${prNumber}: no se pudieron atender los comandos`, error));
  });
}

// A bug-fix PR's "Closes #N" (see
// docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md) makes GitHub
// close the issue as soon as a human merges it, and listTrackingIssues only
// reads open issues, so processIssue never sees it again to mark it done.
// This finishes those off. One closed by hand with slices still unmerged is
// done too, once none of them has a PR open: nothing will move it anymore,
// and left in-progress it was read again every tick — 12 of them cost
// northwind/shoppingcart 15 s a tick. One with a slice PR still open waits
// for that PR.
export async function finishClosedIssues(openPrs: PullRequestStatus[]): Promise<void> {
  if (safeReflectOn()) return finishClosedWorks(openPrs);

  const open = new Set(openPrs.map((pr) => pr.number));
  for (const issue of await listTrackingIssues('in-progress', 'closed')) {
    await syncMergedSlices(issue, openPrs);
    const pending = (await getSlices(issue.number)).filter((slice) => !slice.checked);
    if (pending.some((slice) => slice.prNumber !== null && open.has(slice.prNumber))) continue;
    await setState(issue.number, 'done');
    log.info(
      pending.length
        ? `issue #${issue.number}: cerrado a mano con ${pending.length} slice(s) sin mergear y ningún PR abierto, done`
        : `issue #${issue.number}: cerrado con todas sus slices mergeadas, done`,
    );
  }
}

// With reflect (#501, §8 step 3), the same from the model: the works whose
// issue was closed outside (their closed_outside block), finished once no
// PR of theirs is open: done, or discarded when closed as not planned.
async function finishClosedWorks(openPrs: PullRequestStatus[]): Promise<void> {
  const db = getDb();
  if (!db) return;

  const repo = activeRepo().productRepo;
  const open = new Set(openPrs.map((pr) => pr.number));
  for (const number of await closedOutsideIssues(db, repo)) {
    await syncMergedSlices({ number, title: '', url: issueUrl(number), labels: [] }, openPrs);
    const pending = (await getSlices(number)).filter((slice) => !slice.checked);
    if (pending.some((slice) => slice.prNumber !== null && open.has(slice.prNumber))) continue;
    if (await finishClosedOutside(db, repo, number)) log.info(`issue #${number}: cerrado afuera y sin PRs abiertos, termina`);
  }
}

// The flows a run goes through. The cron tick runs every one of them, over
// everything; an event handler (apps/api/webhooks/handler.ts) only the ones its event
// can move — see apps/api/webhooks/events.ts's scopeForEvent.
export type Flow =
  | 'assign'
  | 'sweeps'
  | 'auto-merge'
  // The request portal's issues (#114): an approved one's PR gets
  // ronin:auto-merge, its merge tells the person; so does the team's issue
  // closing.
  | 'portal'
  // The releases ronin published (#158): their workflow ending tells the
  // portal requests they carried.
  | 'deploys'
  // A repo out of Actions minutes: its CI goes to ronin's runner (#474).
  | 'ci-quota'
  // A running /preview moving to its PR's new commit. Only an event's
  // handler launches it, before it waits for anything (see
  // apps/api/webhooks/handler.ts); the cron pass does it in the sweeps.
  | 'previews'
  | 'issues'
  | 'idle-commands'
  | 'pr-commands'
  | 'review'
  | 'issue-commands'
  | 'updates'
  | 'exploration'
  | 'nightly';

// What an event handler's run covers: its flows, and of their jobs only the
// ones touching one of `resources` (issue-N, pr-N, updates — see locks.ts).
export interface Scope {
  flows: Flow[];
  resources: string[];
  // The comments the events brought (#370): the run looks for mentions on
  // their issue or PR in them, without reading its comments again.
  comments?: EventComment[];
}

// A repo-wide step (assignments, sweeps, auto-merge), under a lock of its
// own so two processes never run it at once: the tick skips it when it's
// taken, a handler waits for it. Never holds anything else while it waits —
// whoever has a step's lock is running it, not waiting — so it can't
// deadlock with the resources a handler pinned.
// `steps` gets how long each step took (#235, stage 1), for tick_complete.
async function repoStep(scope: Scope | undefined, flow: Flow, fn: () => Promise<void>, steps?: Record<string, number>): Promise<void> {
  if (scope && !scope.flows.includes(flow)) return;
  const start = performance.now();
  const ran = await withResourceLock(flow, scope ? 'wait' : 'skip', fn);
  if (!ran) log.info(`${flow}: ya lo está haciendo otro proceso, se salta`);
  else if (steps) steps[flow] = Math.round(performance.now() - start);
}

function numbersOf(resources: string[], prefix: 'pr' | 'issue'): number[] {
  return resources.flatMap((r) => (r.startsWith(`${prefix}-`) ? [Number(r.slice(prefix.length + 1))] : []));
}

// The issues of the repo's current Linear cycle first (#101), each group in
// its usual order: when there are more issues than slots
// (TICK_CONCURRENCY), the cycle's get them first. Only on the cron pass — an
// event's run is about one issue anyway. Without a Linear key, or if Linear
// fails, the order stays as it was.
export async function cycleFirst(issues: TrackingIssue[]): Promise<TrackingIssue[]> {
  const key = linearKey(activeRepo());
  if (!key || issues.length < 2) return issues;
  try {
    const cycle = await currentCycle(activeRepo(), key);
    const inCycle = new Set(cycle?.issues.flatMap((i) => (i.githubNumber !== undefined ? [i.githubNumber] : [])) ?? []);
    const first = issues.filter((i) => inCycle.has(i.number));
    if (first.length > 0) log.info(`ciclo ${cycle!.number} de Linear: primero ${first.map((i) => `#${i.number}`).join(', ')}`);
    return [...first, ...issues.filter((i) => !inCycle.has(i.number))];
  } catch (error) {
    log.info(`Linear: no se pudo leer el ciclo actual, sigue el orden de siempre (${(error as Error).message.split('\n')[0]})`);
    return issues;
  }
}

// Measured (platform/timing.ts): its steps, its discovery, its jobs and how much
// of it went to GitHub go in tick_complete.
// And with one memo (platform/github/run-memo.ts): the open PRs its steps
// list are read once for the whole run (#370).
async function tickOneRepo(scope?: Scope): Promise<void> {
  if (!(await integrationsReady())) return;
  return withGithubMemo(() => measure((measurement) => tickRepo(scope, measurement)), scope?.comments);
}

// A workspace needs its integrations before ronin works in it (#501): one
// for issues, chosen by hand; one for code, and an agent, with their
// credentials. Until then nothing of the repo runs, by tick or by event,
// and the dashboard says what's missing. Without a database there are no
// workspaces, and it runs as before.
const MISSING_TEXT: Record<Missing, string> = {
  key: 'RONIN_CONNECTIONS_KEY en .env',
  code: 'una conexión de código con su credencial',
  issues: 'una integración de issues elegida',
  agent: 'un agente con su credencial',
};

async function integrationsReady(): Promise<boolean> {
  const db = getDb();
  if (!db) return true;
  const repo = activeRepo().productRepo;
  const { ready, missing } = await readiness(db, config.connectionsKey, repo);
  if (!ready) log.info(`${repo}: ronin no toma trabajo hasta que tenga ${missing.map((m) => MISSING_TEXT[m]).join(', ')} (Ajustes → Integraciones)`);
  return ready;
}

// What personal mode doesn't run (#503): reviews of other people's PRs and
// of spec PRs, explorations, and the entries in Novedades of the deploys.
const PERSONAL_OFF: ReadonlySet<Flow> = new Set<Flow>(['review', 'exploration', 'updates']);

async function tickRepo(scope: Scope | undefined, measurement: Measurement): Promise<void> {
  const start = Date.now();
  const steps: Record<string, number> = {};
  resetTickMetrics();
  // In personal mode (#503) ronin works only on what the dev delegated: no
  // review of other people's PRs, no specs, explorations, portal or deploys.
  const personal = config.mode === 'personal';
  const runs = (flow: Flow) => (!scope || scope.flows.includes(flow)) && !(personal && PERSONAL_OFF.has(flow));
  if (scope) log.info(`evento en ${activeRepo().productRepo}: ${scope.flows.join(', ')} sobre ${scope.resources.join(', ')}`);
  else log.info(`tick start (commit ${await currentCommit()}, repo ${activeRepo().productRepo})`);
  // Out of GitHub API calls, every step would fail one by one: the pass
  // waits for the reset instead, and nothing counts an attempt (#508).
  if (await githubWait()) return;

  let justStarted: TrackingIssue[] = [];
  await repoStep(
    scope,
    'assign',
    async () => {
      justStarted = personal ? await discoverDelegatedIssues() : [...(await discoverAssignedSpecs()), ...(await discoverAssignedIssues())];
    },
    steps,
  );
  // The Linear projects and cycles still owed to issues ronin opened (#101);
  // a failure is only logged, and retried next tick.
  if (!scope && !personal) await processLinearAssignments().catch((error) => log.error('Linear: no se pudieron aplicar los proyectos pendientes', error));

  // What closed PRs leave behind: issues a merge finished, previews, and
  // the worktrees of slices no longer open — sweepOrphanedWorktrees skips
  // the issues another process holds right now (see its own comment).
  await repoStep(
    scope,
    'sweeps',
    async () => {
      const open = await listAllOpenRoninPrs().catch((error) => {
        log.error('no se pudieron leer los PRs abiertos de ronin', error);
        return null;
      });
      if (open) await finishClosedIssues(open).catch((error) => log.error('no se pudieron cerrar los issues ya terminados', error));
      await sweepPreviews().catch((error) => log.error('previews: no se pudieron barrer las de PRs cerrados', error));
      try {
        if (!open) return;
        await sweepOrphanedWorktrees(open);
        await pruneFailureSignatures(open.map((pr) => pr.number));
        await pruneInternalReviewedSha(open.map((pr) => pr.number));
      } catch (error) {
        log.error('worktrees: no se pudieron barrer los de PRs cerrados', error);
      }
    },
    steps,
  );
  // Before the flows, so a merge doesn't wait behind a long review run. Not
  // in personal mode (#503): the PRs are the dev's, and the dev merges them.
  if (!personal)
    await repoStep(
      scope,
      'auto-merge',
      () => sweepAutoMerge().catch((error) => log.error('auto-merge: no se pudieron revisar los PRs con el label', error)),
      steps,
    );
  // A repo out of Actions minutes runs its CI on ronin's runner (#474).
  if (!personal)
    await repoStep(
      scope,
      'ci-quota',
      () => followCiQuota().catch((error) => log.error('ci: no se pudo revisar si al repo se le acabaron los minutos de Actions', error)),
      steps,
    );
  if (!personal)
    await repoStep(
      scope,
      'portal',
      () => followPortalIssues().catch((error) => log.error('portal: no se pudieron seguir los issues de los pedidos', error)),
      steps,
    );
  // The releases published from the dashboard (#158): how their workflow ended.
  if (activeRepo().deploy && !personal)
    await repoStep(scope, 'deploys', () => followDeploys().catch((error) => log.error('deploy: no se pudieron seguir los despliegues', error)), steps);
  // The portal requests' merged PRs, out on their own (#353): on the cron
  // pass only, so what merged meanwhile goes out together.
  if (!scope && !personal && activeRepo().deploy?.auto) await repoStep(scope, 'deploys', () => autoDeploy(), steps);

  // What this run's jobs are narrowed to — the event's resources, plus any
  // issue its assignment just started.
  const resources = scope ? [...scope.resources, ...justStarted.map((issue) => issueResource(issue.number))] : null;
  let inProgress: TrackingIssue[] = [];
  let allPrs: PullRequestStatus[] | null = null;
  let discoveryMs: number | undefined;
  let jobsMs: number | undefined;
  try {
    const discoveryStart = performance.now();
    if (runs('issues') || runs('idle-commands')) {
      // What a person did in the tracker, before deciding with the model.
      if (safeReflectOn()) await ingestOutside().catch((error) => log.error('modelo: no se pudo leer lo que cambió en los issues', error));
      inProgress = await inProgressIssues();
      // Merge in whatever this same run just moved to in-progress — GitHub's
      // issue-list-by-label query can lag a few seconds behind a label applied
      // moments earlier by discoverAssignedSpecs/discoverAssignedIssues above,
      // so a freshly-assigned issue could otherwise sit unstarted until the
      // *next* tick noticed it. See both functions' own doc comments.
      for (const issue of justStarted) {
        if (!inProgress.some((i) => i.number === issue.number)) inProgress.push(issue);
      }
      if (!scope) {
        inProgress = await cycleFirst(inProgress);
        log.info(`${inProgress.length} issue(s) en progreso`);
      }
      // One batched read for every issue's stack instead of a `gh pr list` +
      // a `gh pr view` per PR per issue — see
      // docs/superpowers/specs/2026-08-01-pr-list-batching-design.md. Without
      // it no issue job is built: that failure is shared by every issue (not
      // attributable to any one of them), so it gets the same treatment as
      // AgentQuotaError: log and retry next run, never escalate.
      try {
        allPrs = await listAllOpenRoninPrs();
      } catch (error) {
        log.info(`listAllOpenRoninPrs falló, reintentando en la próxima corrida: ${(error as Error).message}`);
      }
    }
    // Only starts a separate process (see domains/explorations/schedule.ts), so it
    // never holds this tick up; a failure here is logged, never escalated.
    if (!personal)
      await repoStep(
        scope,
        'nightly',
        () => maybeLaunchNightlyExploration().catch((error) => log.error('exploración nocturna: no se pudo lanzar', error)),
        steps,
      );

    // Every flow's discovery at once, then all of their work in one pool:
    // a long external review no longer holds back an issue's quick fix, a
    // /spike or a release's entry in Novedades, and nothing waits for a whole other flow
    // to finish first. The flows share nothing, and each discovery handles
    // its own failure — one of them failing only leaves its own jobs out.
    const prs = resources ? numbersOf(resources, 'pr') : undefined;
    const issues = resources ? numbersOf(resources, 'issue') : undefined;
    const discovered = await Promise.all([
      runs('issues') && allPrs ? issueJobs(inProgress, allPrs) : [],
      runs('idle-commands') && allPrs ? idleCommandJobs(allPrs, inProgress) : [],
      // Only ever in an event's scope: a command on a PR, straight to it.
      runs('pr-commands') && prs ? prs.map((pr) => commandJob(pr)) : [],
      runs('review') ? externalReviewJobs(prs) : [],
      runs('review') ? specRevisionJobs(allPrs, prs) : [],
      runs('issue-commands') ? spikeJobs(issues) : [],
      runs('updates') ? updateJobs() : [],
      runs('exploration') ? explorationPrJobs() : [],
    ]);
    const jobs = discovered.flat().filter((job) => !resources || job.resources.some((r) => resources.includes(r)));
    discoveryMs = Math.round(performance.now() - discoveryStart);
    const jobsStart = performance.now();
    // What a person waits on first, then new work, then the background
    // (workers/priority.ts, #508); each kind's cap and the repo's slots
    // still say how many at once.
    await runJobs(byPriority(jobs).map(guarded), concurrencyFor(), JOB_CAPS);
    jobsMs = Math.round(performance.now() - jobsStart);
  } finally {
    // Always emitted, even when a discovery failed — durationMs vs.
    // agentRunsDurationMs is what tells whether a tick was mostly spent
    // waiting on sequential `claude -p` runs (an argument for parallelizing
    // them) or on something else entirely.
    const { agentRuns, agentRunsDurationMs } = getTickAgentMetrics();
    const github = measurement.spans.get(GITHUB_SPAN);
    log.metric(scope ? 'event_complete' : 'tick_complete', {
      durationMs: Date.now() - start,
      issuesInProgress: inProgress.length,
      agentRuns,
      agentRunsDurationMs,
      repo: activeRepo().productRepo,
      steps,
      discoveryMs,
      jobsMs,
      githubMs: Math.round(github?.ms ?? 0),
      githubCalls: github?.count ?? 0,
      githubOps: githubOpsOf(measurement.spans),
    });
  }
}

// Entry point invoked once per cron run (see index.ts): the reconciliation
// pass, over every flow and everything in them — it picks up whatever no
// event handler did (a webhook that never arrived, a runner that was down)
// and the periodic work no event starts (sweeps, nightly exploration).
// Every repo at once, each in its own withActiveRepo (an AsyncLocalStorage,
// so they never see each other's), with its own queue of agent slots
// (locks.ts): a repo with a lot of work never holds another's back. A repo
// whose tick throws is logged and skipped for this run; it never stops the
// rest of repos.json from ticking.
// `repo`: only that one (a probe saw it change, #503); the sweeps across
// every repo run anyway, they read only the database.
export async function tick(opts: { repo?: string } = {}): Promise<void> {
  // The model's blocks of a quota that came back (#501): across every repo, once.
  await settleModelQuotas().catch((error) => log.error('modelo: no se pudieron resolver los bloqueos de cuota', error));
  // Portal requests (#114) whose worker died: across every repo, once.
  await sweepPortalRequests().catch((error) => log.error('portal: no se pudieron revisar los pedidos en curso', error));
  // Those waiting on the person (#404): a reminder, or cancelled.
  await expirePortalRequests().catch((error) => log.error('portal: no se pudieron revisar los pedidos en espera', error));
  // Meetings (#62) still to read whose worker died, likewise.
  await sweepMeetings().catch((error) => log.error('reuniones: no se pudieron revisar las reuniones por leer', error));
  const repos = (await loadRepos()).filter((r) => !opts.repo || r.productRepo === opts.repo);
  await Promise.all(
    repos.map(async (repo) => {
      try {
        await withActiveRepo(repo, () => tickOneRepo());
      } catch (error) {
        log.error(`tick: ${repo.productRepo} falló, sigue con el resto: ${(error as Error).message}`);
      }
    }),
  );
}

async function settleModelQuotas(): Promise<void> {
  const db = getDb();
  if (!db) return;

  const resolved = await settleQuotaBlocks(db, { source: 'tick' }, async (resource) => (await canLaunch(resource)).ok);
  if (resolved > 0) log.info(`modelo: ${resolved} bloqueo(s) de cuota resueltos, la cuota volvió`);
}

// One event's run, in its own process (apps/api/webhooks/handler.ts) inside
// withActiveRepo. Takes every resource of the scope first, waiting for
// whoever holds them, so everything it reads after is fresh. `onPinned`
// runs once it has them, before reading anything.
// Repo-wide steps that never touch the event's issue or PR, run before
// waiting for them (#474): a suite failed for lack of Actions minutes comes
// with its PR, and a long review holding that PR kept the CI from moving to
// ronin's runner for as long as the review took.
const UNPINNED: Flow[] = ['ci-quota'];

export async function runScoped(scope: Scope, onPinned: () => Promise<void> = async () => {}): Promise<void> {
  if (scope.flows.includes('ci-quota')) {
    await repoStep(scope, 'ci-quota', () =>
      followCiQuota().catch((error) => log.error('ci: no se pudo revisar si al repo se le acabaron los minutos de Actions', error)),
    );
  }
  const pinned = { ...scope, flows: scope.flows.filter((flow) => !UNPINNED.includes(flow)) };
  if (pinned.flows.length === 0) {
    await onPinned();
    return;
  }
  await pinResources(pinned.resources);
  try {
    await onPinned();
    await tickOneRepo(pinned);
  } finally {
    await unpinResources();
  }
}
