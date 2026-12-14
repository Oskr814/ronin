import { runAgentTask } from '@platform/agents/agent-task.js';
import { fetchCommit, isCommitAvailable, pinReviewedSha } from '@platform/git/worktree.js';
import { getInternalReviews, seedInternalReviews, setInternalReview } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { reviewTask } from './prompts.js';
import { reviewPr } from './publish.js';
import { isQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import { reviewCode, setReviewStatus } from './code.js';
import { isRoninBranch } from '@platform/git/ronin-branch.js';

// The internal review of ronin's own PRs (#194): all of their code is
// written by AI, so before a person reviews one, the same review that ronin
// runs on other people's PRs goes over it — but nothing of it is published.
// ronin fixes the critical and important findings itself, on the PR's
// branch, and leaves what only a person can decide as questions in the
// description («## Preguntas»), which auto-merge waits on. Minor findings
// and what was already there before the PR are left alone.
//
// Once per head commit: the head it ends on (its fix included) is recorded
// as reviewed, so its own push doesn't start another round, and a later
// commit (an answer to a question, a requested change) is reviewed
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
  if (!sha) return undefined;
  if (await isCommitAvailable(sha)) return sha;
  await fetchCommit(sha);
  return (await isCommitAvailable(sha)) ? sha : undefined;
}

// Without quota it doesn't start, and cut by the quota it isn't a failure
// (#508): the commit stays unreviewed, its status says until when, it runs
// once the quota is back, and auto-merge waits for it. Either way it throws
// the AgentQuotaError.
export async function runInternalReview(issue: { number: number | null; key: string; workId?: string }, pr: ReviewedPr): Promise<void> {
  const head = pr.headRefOid;
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(pr.number, waiting, { sha: head, context: STATUS_CONTEXT });
    throw waiting;
  }

  await setReviewStatus(pr.number, 'pending', 'ronin está revisando su propio código…', { sha: head, context: STATUS_CONTEXT });
  try {
    const previousSha = await previousReviewed(pr.number);
    const run = await reviewPr({
      prNumber: pr.number,
      headRefName: pr.headRefName,
      headSha: head,
      baseRefName: pr.baseRefName,
      ...(previousSha ? { previousSha } : {}),
      threadHistory: [],
      openThreads: [],
      canExecute: true,
      mentions: [],
      own: true,
    });
    const toAttend = run.findings.filter((f) => f.severity !== 'minor' && f.origin?.kind !== 'preexisting');
    log.metric('internal_review', {
      prNumber: pr.number,
      mode: run.scope.mode,
      findings: run.findings.length,
      toAttend: toAttend.length,
      decisions: toAttend.filter((f) => f.type === 'decision').length,
      agentMs: run.agentMs,
    });

    let ended = head;
    if (toAttend.length > 0) {
      await runAgentTask(
        reviewTask({
          type: 'fix-findings',
          from: 'agent',
          issueNumber: issue.number,
          issueKey: issue.key,
          ...(issue.workId ? { workId: issue.workId } : {}),
          prNumber: pr.number,
          findings: toAttend,
        }),
      );
      const repo = await reviewCode();
      ended = (await repo.code.getChange(repo.change(pr.number))).headSha;
    }
    // Keeps the reviewed commit around for the next round, which is
    // incremental against it; a failure here only costs that.
    await pinReviewedSha(pr.number, ended).catch((error) => log.error(`review interna pull request #${pr.number}: no se pudo fijar el SHA revisado`, error));
    await setInternalReview(pr.number, { reviewed: ended });
    const summary =
      toAttend.length === 0 ? 'Sin hallazgos para atender' : `${toAttend.length} ${toAttend.length === 1 ? 'hallazgo atendido' : 'hallazgos atendidos'}`;
    await setReviewStatus(pr.number, 'success', summary, { sha: ended, context: STATUS_CONTEXT });
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(pr.number, error, { sha: head, context: STATUS_CONTEXT });
      throw error;
    }

    // Not a failure of the code (#491): the commit isn't marked failed and
    // auto-merge doesn't wait for it. The tablero says it didn't run and
    // offers asking for it again.
    await setInternalReview(pr.number, { failed: head });
    await setReviewStatus(pr.number, 'success', 'La review interna no corrió: se puede pedir de nuevo desde el tablero', {
      sha: head,
      context: STATUS_CONTEXT,
    });
    throw error;
  }
}
