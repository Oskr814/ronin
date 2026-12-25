// What the tick does with a slice's PR before deciding: its record, what
// was asked from the tablero on it and the slices that merged.
import { claimTableroMentions, releaseTableroMentions, settleTableroMention, tableroMentions } from '@platform/commands/mentions.js';
import { linearIdInPr, linearRefFrom, withLinearLink } from '@platform/linear/linear.js';
import type { TrackingIssue } from '@domains/model/types.js';
import { othersOpenThreads, readPrStatus, retargetDependents, setPrBody, setRoninStatus } from '@domains/model/repo-code.js';
import { repoIssueComments } from '@domains/model/repo-issues.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { reviewTask } from '@domains/review/prompts.js';
import { ownPrGeneralComments } from '@domains/review/general.js';
import { isCancelled } from '@platform/agents/errors.js';
import { isQuotaWait, logQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import type { PullRequestStatus, StackedPr } from '@domains/model/types.js';
import { withDashboardFooter } from '@platform/integrations/contract/change-body.js';
import { modelWrites } from '@domains/model/writes.js';
import { stagedOnPr } from '@domains/model/staged.js';
import { REVIEWING_STAGED } from '@domains/review/internal.js';
import { getDb } from '@platform/db/db.js';
import { noteMergedChange } from '@domains/develop/autonomy/outcomes.js';
import { changeAutonomyStep, settleShadowOnMerge } from '@domains/develop/autonomy/changes.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { targetOf, nameOf, reviewIssueOf, prUrl, getSlices } from '../work.js';

// The PR's body with "Part of ENG-n" (or "Fixes ENG-n" on the issue's last
// slice). The identifier comes from the PR itself once linked, or else from
// the Linear bot's comment on the issue; an issue without one leaves the body
// as is.
async function withLinearLinkFor(issue: TrackingIssue, pr: StackedPr): Promise<string> {
  // A work of another tracker carries its reference from openChange (B4).
  if (issue.number === null) return pr.body;
  try {
    const id = linearIdInPr(pr.body) ?? linearRefFrom((await repoIssueComments(issue.number)).map((c) => ({ author: c.author ?? '', body: c.body })))?.id;
    if (!id) return pr.body;
    const slices = await getSlices(targetOf(issue));
    return withLinearLink(pr.body, id, pr.sliceIndex === slices.length - 1);
  } catch (error) {
    log.error(`no se pudo leer el issue de Linear de ${nameOf(issue)}`, error);
    return pr.body;
  }
}

// The slice's PR in the model, and the footer of its
// description: what every pass does with it first, whatever it decides.
export async function recordSlice(issue: TrackingIssue, pr: StackedPr): Promise<void> {
  await modelWrites().slicePr(targetOf(issue), pr.sliceIndex, {
    number: pr.number,
    url: prUrl(pr.number),
    branch: pr.headRefName,
    draft: pr.isDraft,
    headSha: pr.headRefOid,
    title: pr.title,
    author: pr.author,
  });

  // ronin's hidden marker at the bottom of every PR it opens
  // (change-body.ts), and the line that links it to the issue's Linear issue, if
  // it has one (linear.ts). Both idempotent, and best-effort: a failed edit
  // only means the PR goes without them until the next tick, never a blocked
  // slice.
  const bodyWithHelp = withDashboardFooter(await withLinearLinkFor(issue, pr));
  if (bodyWithHelp !== pr.body) {
    try {
      await setPrBody(pr.number, bodyWithHelp);
    } catch (error) {
      log.error(`no se pudo actualizar la descripción del pull request #${pr.number}`, error);
    }
  }
}

// What was asked from the tablero on the PR (#446), which the tick answers
// before deciding anything about it, in one fix-findings run (#836): every
// request, and the open review threads (#995). Returns the PR as it is
// after it: the run may have pushed.
export async function answerMentions(issue: TrackingIssue, pr: StackedPr): Promise<StackedPr> {
  // The read itself is wrapped on purpose: a transient failure must stay
  // local to this flow, never reach tick()'s catch and put the whole issue
  // in `blocked` (which also emails a human). Each one is taken here:
  // another process may have it.
  let asked: Awaited<ReturnType<typeof tableroMentions>> = [];
  try {
    asked = await claimTableroMentions(await tableroMentions(activeRepo().productRepo, pr.number));
  } catch (error) {
    log.error(`pull request #${pr.number}: no se pudieron leer los pedidos del tablero`, error);
  }
  if (asked.length === 0) return pr;

  // Without quota, the PR's status says until when and the requests wait,
  // back in line (#508).
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(pr.number, waiting, { sha: pr.headRefOid });
    await releaseTableroMentions(asked.map((m) => m.id));
    return pr;
  }

  try {
    // Every request carries the open threads (#995): with the review's
    // fix-comments they're what's asked, otherwise the agent answers the ones the request touches.
    // With them, the general comments and the reviews' text (#1080).
    const [openThreads, generalComments] = await Promise.all([
      othersOpenThreads(pr.number),
      ownPrGeneralComments(
        pr.number,
        asked.map((m) => m.id),
      ),
    ]);
    await setRoninStatus(pr.number, 'pending', 'ronin está atendiendo lo que se pidió…');
    await runAgentTask(
      reviewTask({
        type: 'fix-findings',
        from: 'person',
        pr: 'own',
        ...reviewIssueOf(issue),
        prNumber: pr.number,
        asked,
        openThreads,
        ...(generalComments.length ? { generalComments } : {}),
      }),
    );
    // Its commit waits for the review (#1256): the pull request says so until it goes out.
    if (await stagedOnPr(getDb(), activeRepo().productRepo, pr.number)) await setRoninStatus(pr.number, 'pending', REVIEWING_STAGED);
    else await setRoninStatus(pr.number, 'success', 'Pedidos atendidos');
    for (const m of asked) await settleTableroMention(m);
    // `pr` was read before a claude -p run that can take up to 30 minutes
    // and may itself push a commit, so its checks/review fields can be stale
    // now — re-read before the planner decides on it.
    return { ...pr, ...(await readPrStatus(pr.number)) };
  } catch (error) {
    // Local failure, not the issue-wide catch in tick(): a request that
    // doesn't land shouldn't block the slice loop.
    if (isQuotaWait(error)) {
      await postQuotaWait(pr.number, error, { sha: pr.headRefOid }).catch((e) =>
        log.error(`pull request #${pr.number}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`fix-findings PR #${pr.number}`, error);
      await releaseTableroMentions(asked.map((m) => m.id)).catch(() => {});
    } else if (isCancelled(error)) {
      // Cancelled (#1192): what was asked waits, with its work paused.
      await setRoninStatus(pr.number, 'success', 'Se canceló: ronin lo retoma al reanudar el trabajo');
      await releaseTableroMentions(asked.map((m) => m.id)).catch(() => {});
    } else {
      await setRoninStatus(pr.number, 'error', 'No se pudo atender lo que se pidió — ver logs del tick');
      log.error(`fix-findings failed for PR #${pr.number}`, error);
      for (const m of asked) await settleTableroMention(m, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    }

    return pr;
  }
}

// Slice PRs are merged by a human (see planIssue), so ronin finds out
// here instead of at merge time: a slice whose PR is no longer open and was
// merged gets checked off, and any PR stacked on it moves to its base before
// bottomBaseIsRoot looks at it. Returns allPrs with those new bases. The
// merged branch's worktree goes with the next sweepOrphanedWorktrees. A PR
// closed without merging is left alone, so the empty-stack check below still
// escalates it; the model notes its change closed, for whoever follows the
// work (a portal request, #838). What came of each one is noted for the autonomy (#739),
// against the work's technical proposal when a run left one (#839),
// whoever merged it.
export async function syncMergedSlices(issue: TrackingIssue, allPrs: PullRequestStatus[]): Promise<PullRequestStatus[]> {
  const open = new Set(allPrs.map((p) => p.number));
  let prs = allPrs;
  for (const slice of await getSlices(targetOf(issue))) {
    if (slice.checked || slice.discarded || slice.prNumber === null || open.has(slice.prNumber)) continue;
    const merged = await readPrStatus(slice.prNumber);
    if (merged.state === 'CLOSED') await modelWrites().sliceClosed(targetOf(issue), merged.number);
    if (merged.state !== 'MERGED') continue;

    await modelWrites().sliceMerged(targetOf(issue), slice.index, merged.number);
    await noteOutcome(issue, merged.number);
    await settleShadowOnMerge(merged.number).catch((error) => log.error(`${nameOf(issue)}: no se pudo anotar la sombra de #${merged.number}`, error));
    await retargetDependents(merged.headRefName, merged.baseRefName);
    prs = prs.map((p) => (p.baseRefName === merged.headRefName ? { ...p, baseRefName: merged.baseRefName } : p));
    log.info(`${nameOf(issue)}: parte ${slice.index + 1} mergeada (pull request #${merged.number})`);
  }
  return prs;
}

// The autonomy of each open PR of the work (#839): with its technical
// proposal, the level of its app and scope says whether ronin notes what
// it would have done, or approves it itself once the gates pass. Best
// effort, each PR on its own: a failure leaves it for a dev, as before.
export async function followAutonomy(issue: TrackingIssue, prs: StackedPr[]): Promise<void> {
  if (prs.length === 0) return;
  const technical = await modelWrites()
    .technical(targetOf(issue))
    .catch((error) => void log.error(`${nameOf(issue)}: no se pudo leer su propuesta técnica`, error));
  if (!technical) return;

  for (const pr of prs) {
    try {
      const step = await changeAutonomyStep({ technical, issueNumber: issue.number, pr });
      if (step !== 'none') log.info(`${nameOf(issue)}: autonomía del pull request #${pr.number}: ${step}`);
    } catch (error) {
      log.error(`${nameOf(issue)}: no se pudo seguir la autonomía del pull request #${pr.number}`, error);
    }
  }
}

async function noteOutcome(issue: TrackingIssue, pr: number): Promise<void> {
  const technical = await modelWrites()
    .technical(targetOf(issue))
    .catch((error) => void log.error(`${nameOf(issue)}: no se pudo leer su propuesta técnica`, error));

  await noteMergedChange({
    pr,
    source: 'issue',
    ...(issue.number !== null ? { issueNumber: issue.number } : {}),
    ...(technical
      ? { proposal: { technical: technical.proposal, estimated: technical.estimate.scope }, ...(technical.app ? { app: technical.app } : {}) }
      : {}),
  });
}
