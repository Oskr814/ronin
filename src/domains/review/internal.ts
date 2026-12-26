import { askedOf, type AskedWork } from './work-text.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { fetchCommit, isCommitAvailable, pinReviewedSha } from '@platform/git/worktree.js';
import { getInternalReviews, seedInternalReviews, setInternalReview } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { reviewTask } from './prompts.js';
import { reviewPr } from './publish.js';
import { isCancelled, isRunCut } from '@platform/agents/errors.js';
import { isQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import { reviewCode, setReviewStatus } from './code.js';
import { isRoninBranch } from '@platform/git/ronin-branch.js';
import { getDb } from '@platform/db/db.js';
import { markStagedReview, stagedById, type StagedChange } from '@domains/model/staged.js';
import type { ReviewFinding } from './types.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { ActionInput } from '@platform/actions/catalog.js';
import { lineTextIn } from './findings/anchor.js';
import { anyUnfixed, filesLeft, openFindings, routeFindings, toFixFindings, type FindingOutcome, type Routed } from './findings/from-review.js';
import { saveFindings } from './findings/store.js';
import { closeResolved, knownAt } from './analyze.js';
import { branchFilesAt } from './present/local-files.js';
import type { Finding } from './present/types.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';

// The internal review of ronin's own PRs (#194): all of their code is
// written by AI, so before a person reviews one, the same review that ronin
// runs on other people's PRs goes over it — but nothing of it is published.
// ronin fixes the critical and important findings itself, on the PR's
// branch, takes the decisions it can, and leaves the rest as findings on the
// PR's code (#1450): nothing of it holds the merge back. On a change that
// goes on without a person (`alone`), it takes every decision, and only what
// it couldn't fix leaves it for a review (develop/autonomy/changes.ts).
// Minor findings and what was already there before the PR are left alone.
//
// Once per head commit: the head it ends on (its fix included) is recorded
// as reviewed, so its own push doesn't start another round, and a later
// commit (a requested change) is reviewed
// incrementally against it.

// The same status as everything else ronin does on a PR (#836): one state per PR.
const STATUS_CONTEXT = 'ronin/review';

// The PR it reviews, as whoever asks for it has it.
export interface ReviewedPr {
  number: number;
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
}

// How many of ronin's open PRs the first seeding records.
const OPEN_PR_LIMIT = 300;

// ronin's open PRs (its branches, `ronin/…`, also under the name the repository's rules gave them, #991) and the commit each one is at.
async function openRoninHeads(): Promise<Array<{ number: number; headRefOid: string }>> {
  const repo = await reviewCode();
  const open = await repo.code.listChanges(repo.project, { state: 'open', branchMatch: isRoninBranch, first: OPEN_PR_LIMIT });

  return open.map((pr) => ({ number: pr.number, headRefOid: pr.headSha }));
}

// Whether the PR's head still needs its internal review: not done yet, and
// not already failed on that same commit. The first time, the PRs already
// open are recorded as reviewed (seedInternalReviews) before deciding.
export async function internalReviewDue(pr: Pick<ReviewedPr, 'number' | 'headRefOid'>): Promise<boolean> {
  if (!(await getInternalReviews()).seeded) await seedInternalReviews(await openRoninHeads());
  const { reviewed, failed } = await getInternalReviews();
  return reviewed[pr.number] !== pr.headRefOid && failed[pr.number] !== pr.headRefOid;
}

// The last reviewed commit, when it's still around: the next round only
// looks at what changed since.
async function previousReviewed(prNumber: number): Promise<string | undefined> {
  const sha = (await getInternalReviews()).reviewed[prNumber];

  return sha ? availableSha(sha) : undefined;
}

async function availableSha(sha: string): Promise<string | undefined> {
  if (await isCommitAvailable(sha)) return sha;
  try {
    await fetchCommit(sha);
  } catch {
    // Not there to fetch: the round reads the whole change.
  }

  return (await isCommitAvailable(sha)) ? sha : undefined;
}

// Without quota it doesn't start, and cut by the quota it isn't a failure
// (#508): the commit stays unreviewed, its status says until when, it runs
// once the quota is back, and auto-merge waits for it. Either way it throws
// the AgentQuotaError.
// The work a review is of, with what was asked: its part, whose criteria the
// review checks, and its spec approved in ronin (work-text.ts).
export interface ReviewedWork extends AskedWork {
  number: number | null;
  key: string;
  workId?: string;
  // Its change goes on without a person's review (Libre, Tácita): ronin leaves no decision open (#1450).
  alone?: boolean;
}

export async function runInternalReview(issue: ReviewedWork, pr: ReviewedPr): Promise<void> {
  const head = pr.headRefOid;
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(pr.number, waiting, { sha: head, context: STATUS_CONTEXT });
    throw waiting;
  }

  await setReviewStatus(pr.number, 'pending', 'ronin está revisando su propio código…', { sha: head, context: STATUS_CONTEXT });
  try {
    const previousSha = await previousReviewed(pr.number);
    // Incremental, with the findings it shows (#1256): the ones the new commits fixed close.
    const key = { repo: activeRepo().productRepo, pr: pr.number, headSha: head };
    const known = previousSha ? await knownAt({ baseRefName: pr.baseRefName, headSha: head }, key) : [];
    const run = await reviewPr({
      prNumber: pr.number,
      headRefName: pr.headRefName,
      headSha: head,
      baseRefName: pr.baseRefName,
      ...(previousSha ? { previousSha } : {}),
      ...(known.length ? { known } : {}),
      threadHistory: [],
      openThreads: [],
      canExecute: true,
      mentions: [],
      own: true,
      ...askedOf(issue),
    });
    const toAttend = toAttendOf(run.findings);
    log.metric('internal_review', {
      prNumber: pr.number,
      mode: run.scope.mode,
      findings: run.findings.length,
      toAttend: toAttend.length,
      decisions: toAttend.filter((f) => f.type === 'decision').length,
      agentMs: run.agentMs,
    });

    await closeResolved({ known }, run, key).catch((error) =>
      log.error(`review interna pull request #${pr.number}: no se pudieron cerrar los hallazgos resueltos`, error),
    );
    const routed = routeFindings(toAttend);
    let ended = head;
    let outcomes: FindingOutcome[] | undefined;
    if (toFixFindings(routed).length > 0) {
      outcomes = await attend(issue, routed, { prNumber: pr.number });
      const repo = await reviewCode();
      ended = (await repo.code.getChange(repo.change(pr.number))).headSha;
    }
    // What's left for a person, on the PR's code (#1244): a failure here only costs showing them.
    await keepOnPr(pr, routed, outcomes, { reviewed: head, ended }).catch((error) =>
      log.error(`review interna pull request #${pr.number}: no se pudieron guardar sus hallazgos`, error),
    );
    const unfixed = anyUnfixed(openFindings(routed, outcomes, NO_DIFFS));
    // Keeps the reviewed commit around for the next round, which is
    // incremental against it; a failure here only costs that.
    await pinReviewedSha(pr.number, ended).catch((error) => log.error(`review interna pull request #${pr.number}: no se pudo fijar el SHA revisado`, error));
    await setInternalReview(pr.number, { reviewed: ended, ...(unfixed ? { unfixed } : {}) });
    await setReviewStatus(pr.number, 'success', summaryOf(toFixFindings(routed).length), { sha: ended, context: STATUS_CONTEXT });
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(pr.number, error, { sha: head, context: STATUS_CONTEXT });
      throw error;
    }
    // Cancelled (#1192): it isn't one that failed, and runs again once the work is resumed.
    if (isCancelled(error)) {
      await setReviewStatus(pr.number, 'pending', CANCELLED, { sha: head, context: STATUS_CONTEXT });
      throw error;
    }

    // Not a failure of the code (#491): the commit isn't marked failed and
    // auto-merge doesn't wait for it. The tablero says it didn't run and
    // offers asking for it again.
    await setInternalReview(pr.number, { failed: head });
    await setReviewStatus(pr.number, 'success', NOT_RUN, { sha: head, context: STATUS_CONTEXT });
    throw error;
  }
}

// To tell what was left open, not where.
const NO_DIFFS = { before: [], after: [] };

// What ronin fixes itself: the critical and important findings of the change, not what was there before.
const toAttendOf = (findings: ReviewFinding[]) => findings.filter((f) => f.severity !== 'minor' && f.origin?.kind !== 'preexisting');

const summaryOf = (attended: number) =>
  attended === 0 ? 'Sin hallazgos para atender' : `${attended} ${attended === 1 ? 'hallazgo atendido' : 'hallazgos atendidos'}`;

const CANCELLED = 'Se canceló: ronin la vuelve a correr al reanudar el trabajo';
const NOT_RUN = 'La review interna no corrió: se puede pedir de nuevo desde el tablero';

// On a published pull request while ronin reviews what it'll push (#1256).
export const REVIEWING_STAGED = 'Revisando antes de subir los cambios…';

// The internal review of a change ronin staged and hasn't published
// (#1220): the same review, on its commit in ronin's repo, and the fixes in
// the branch's workshop, which resumes the conversation of the run that
// wrote it and leaves them staged too. So the pull request goes out
// reviewed. What it ended on stays with the change, for the pull request
// once it's open (recordStagedReview). Without quota it throws, and the
// change waits; any other failure doesn't hold it back: it goes out saying
// the review didn't run, as one on a PR would.
export async function reviewStaged(issue: ReviewedWork, staged: StagedChange): Promise<void> {
  const waiting = await quotaWait();
  if (waiting) throw waiting;

  try {
    // On a published pull request (#1256): only what came after what it has,
    // with the findings it shows, to say which ones the new commits fixed.
    const onPr = staged.prNumber;
    // Its pull request says so meanwhile, on what it has now.
    if (onPr && staged.lease) await setReviewStatus(onPr, 'pending', REVIEWING_STAGED, { sha: staged.lease, context: STATUS_CONTEXT });
    const since = onPr && staged.lease ? await availableSha(staged.lease) : undefined;
    const known =
      onPr && since ? await knownAt({ baseRefName: staged.base, headSha: staged.sha }, { repo: activeRepo().productRepo, pr: onPr, headSha: staged.sha }) : [];
    const run = await reviewPr({
      prNumber: 0,
      staged: true,
      run: {
        ...(issue.number !== null ? { issueNumber: issue.number } : {}),
        ...(issue.workId ? { workId: issue.workId } : {}),
        workKey: issue.key,
        sliceIndex: staged.position - 1,
      },
      headRefName: staged.branch,
      headSha: staged.sha,
      baseRefName: staged.base,
      ...(onPr ? { onPr } : {}),
      ...(since ? { previousSha: since } : {}),
      ...(known.length ? { known } : {}),
      threadHistory: [],
      openThreads: [],
      canExecute: true,
      mentions: [],
      own: true,
      ...askedOf(issue),
    });
    const toAttend = toAttendOf(run.findings);
    log.metric('internal_review', { staged: true, findings: run.findings.length, toAttend: toAttend.length, agentMs: run.agentMs });

    const routed = routeFindings(toAttend);
    const outcomes =
      toFixFindings(routed).length > 0
        ? await attend(issue, routed, {
            prNumber: onPr ?? 0,
            staged: { taskId: staged.taskId, branch: staged.branch, sliceIndex: staged.position - 1, ...(onPr ? { onPr: true } : {}) },
          })
        : undefined;
    const ended = await stagedSha(staged);
    // What's left for a person (#1244), kept with the change until its PR is open.
    const { findings } = await leftOpen(staged.base, routed, outcomes, { reviewed: staged.sha, ended }).catch((error: unknown) => {
      log.error(`review interna de ${staged.branch}: no se pudieron ubicar sus hallazgos`, error);

      // Where the review saw them: what it couldn't fix still counts (#1450).
      return { findings: openFindings(routed, outcomes, NO_DIFFS) };
    });

    // What the new commits fixed, closed once they're on the pull request (publish.ts).
    const resolved = run.output.resolveFindings.map((r) => r.findingId);
    await markStagedReview(getDb(), staged.taskId, {
      sha: ended,
      failed: false,
      note: summaryOf(toFixFindings(routed).length),
      findings,
      ...(resolved.length ? { resolved } : {}),
    });
  } catch (error) {
    if (isRunCut(error)) throw error;

    log.error(`review interna de ${staged.branch} antes de publicarla`, error);
    await markStagedReview(getDb(), staged.taskId, { sha: await stagedSha(staged), failed: true, note: NOT_RUN });
  }
}

// ronin fixes what it can and chooses what it can (fix-findings), and says
// what became of each finding by its number.
async function attend(
  issue: ReviewedWork,
  routed: Routed,
  on: { prNumber: number; staged?: { taskId: string; branch: string; sliceIndex: number; onPr?: boolean } },
): Promise<FindingOutcome[] | undefined> {
  let report: ActionInput<'result.report'> | null = null;
  await runAgentTask({
    ...reviewTask({
      type: 'fix-findings',
      from: 'agent',
      issueNumber: issue.number,
      issueKey: issue.key,
      ...(issue.workId ? { workId: issue.workId } : {}),
      prNumber: on.prNumber,
      findings: toFixFindings(routed),
      ...(issue.alone ? { alone: true } : {}),
      ...(on.staged ? { staged: on.staged } : {}),
    }),
    onReport: (r) => {
      report = r;
    },
  });

  return (report as ActionInput<'result.report'> | null)?.findings;
}

// What's left open, on the commit the review ended on: its diff against the base, and the reviewed one's.
async function leftOpen(
  base: string,
  routed: Routed,
  outcomes: FindingOutcome[] | undefined,
  at: { reviewed: string; ended: string },
): Promise<{ findings: Finding[]; after: ChangedFile[] }> {
  // Only the files of what's left: the diff of a whole change can be huge.
  const paths = filesLeft(routed, outcomes);
  if (!paths.length) return { findings: [], after: [] };

  const before = await branchFilesAt(base, at.reviewed, paths);
  const after = at.ended === at.reviewed ? before : await branchFilesAt(base, at.ended, paths);

  return { findings: openFindings(routed, outcomes, { before, after }), after };
}

async function keepOnPr(pr: ReviewedPr, routed: Routed, outcomes: FindingOutcome[] | undefined, at: { reviewed: string; ended: string }): Promise<void> {
  const { findings, after } = await leftOpen(pr.baseRefName, routed, outcomes, at);
  if (!findings.length) return;

  const repo = activeRepo().productRepo;
  const saved = await saveFindings(getDb(), { repo, pr: pr.number, headSha: at.ended, origin: 'run', findings, lineText: lineTextIn(after) });
  log.info(`review interna ${repo}#${pr.number}: ${saved.added} hallazgos nuevos para una persona, ${saved.updated} al día`);
}

// The commit it has now: the fixes may have moved it.
const stagedSha = async (staged: StagedChange) => (await stagedById(getDb(), staged.taskId))?.sha ?? staged.sha;

// Once its pull request is open: reviewed on the commit it goes out with,
// so the review of ronin's PRs doesn't run again, and its status says how it went.
export async function recordStagedReview(prNumber: number, review: NonNullable<StagedChange['review']>): Promise<void> {
  if (!review.failed)
    await pinReviewedSha(prNumber, review.sha).catch((error) => log.error(`review interna pull request #${prNumber}: no se pudo fijar el SHA revisado`, error));
  const unfixed = anyUnfixed((review.findings ?? []) as Finding[]);
  await setInternalReview(prNumber, review.failed ? { failed: review.sha } : { reviewed: review.sha, ...(unfixed ? { unfixed } : {}) });
  await setReviewStatus(prNumber, 'success', review.note, { sha: review.sha, context: STATUS_CONTEXT });
}
