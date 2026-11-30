// What the tick does with a slice's PR before deciding: its record, its
// mentions and the slices that merged.
import { markProcessed } from '@platform/state/processed-comments.js';
import { claimTableroMentions, isTableroMention, releaseTableroMentions, settleTableroMention } from '@platform/commands/mentions.js';
import { linearIdInPr, linearRefFrom, withLinearLink } from '@platform/linear/linear.js';
import {
  retargetDependents,
  getPullRequestStatus,
  setReviewStatus,
  listExternalOpenReviewThreads,
  setPullRequestBody,
  listIssueComments,
  type TrackingIssue,
  type PullRequestStatus,
  type Comment,
} from '@platform/github/github.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { reviewTask } from '@domains/review/prompts.js';
import { isQuotaWait, logQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import type { StackedPr } from '@domains/slices/types.js';
import { commentOrders, findUnprocessedMentions, isFixCommentsCommand } from '@domains/commands/mentions.js';
import { withHelpFooter } from '@domains/commands/help.js';
import { config } from '@platform/config/config.js';
import { modelWrites } from '@domains/model/writes.js';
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
    const id = linearIdInPr(pr.body) ?? linearRefFrom((await listIssueComments(issue.number)).map((c) => ({ author: c.authorLogin, body: c.body })))?.id;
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
      log.error(`no se pudo actualizar la descripción del pull request #${pr.number}`, error);
    }
  }
}

// The mentions and /fix-comments on the PR, which the tick answers before
// deciding anything about it. Returns the PR as it is after them: a run
// may have pushed.
export async function answerMentions(issue: TrackingIssue, pr: StackedPr): Promise<StackedPr> {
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
  try {
    if (mentions.length > 0) {
      await setReviewStatus(pr.number, 'pending', 'ronin está revisando el pull request…');
      await runAgentTask(reviewTask({ type: 'review-request', ...reviewIssueOf(issue), prNumber: pr.number, mentions }));
      await setReviewStatus(pr.number, 'success', 'Review posteada');

      for (const m of mentions) await (isTableroMention(m) ? settleTableroMention(m) : markProcessed(m));
      // `pr` was read before a claude -p run that can take up to 30
      // minutes and may itself push a commit, so its checks/review fields
      // can be stale now — re-read before falling through to the merge
      // decision below. Without this, an already-approved, checks-passing
      // PR that merely got mentioned would sit unmerged until whatever
      // the planner does next (e.g. starting a brand new slice) finishes,
      // since the cron lock is single-flight — not just the usual ~5min
      // tick cadence. See docs/superpowers/specs/2026-07-28-mention-review-design.md.
      pr = { ...pr, ...(await getPullRequestStatus(pr.number)) };
    }
  } catch (error) {
    // Local failure, not the issue-wide catch in tick(): a review-request
    // that doesn't land shouldn't block the slice loop. Nothing was marked
    // done, so the next tick picks these same comments up again.
    if (isQuotaWait(error)) {
      await postQuotaWait(pr.number, error, { sha: pr.headRefOid }).catch((e) =>
        log.error(`pull request #${pr.number}: no se pudo poner el estado de la cuota`, e),
      );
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
      await runAgentTask(reviewTask({ type: 'fix-comments', ...reviewIssueOf(issue), prNumber: pr.number, trigger: commandMentions, openThreads }));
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
        log.error(`pull request #${pr.number}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`fix-comments PR #${pr.number}`, error);
    } else {
      if (commandMentions.length > 0) await setReviewStatus(pr.number, 'error', 'El fix-comments falló — ver logs del tick', { context: 'ronin/fix-comments' });
      log.error(`fix-comments failed for PR #${pr.number}`, error);
    }
  }

  return pr;
}

// Slice PRs are merged by a human (see planIssue), so ronin finds out
// here instead of at merge time: a slice whose PR is no longer open and was
// merged gets checked off, and any PR stacked on it moves to its base before
// bottomBaseIsRoot looks at it. Returns allPrs with those new bases. The
// merged branch's worktree goes with the next sweepOrphanedWorktrees. A PR
// closed without merging is left alone, so the empty-stack check below still
// escalates it.
export async function syncMergedSlices(issue: TrackingIssue, allPrs: PullRequestStatus[]): Promise<PullRequestStatus[]> {
  const open = new Set(allPrs.map((p) => p.number));
  let prs = allPrs;
  for (const slice of await getSlices(targetOf(issue))) {
    if (slice.checked || slice.prNumber === null || open.has(slice.prNumber)) continue;
    const merged = await getPullRequestStatus(slice.prNumber);
    if (merged.state !== 'MERGED') continue;
    await modelWrites().sliceMerged(targetOf(issue), slice.index, merged.number);
    await retargetDependents(merged.headRefName, merged.baseRefName);
    prs = prs.map((p) => (p.baseRefName === merged.headRefName ? { ...p, baseRefName: merged.baseRefName } : p));
    log.info(`${nameOf(issue)}: slice ${slice.index + 1} mergeada (pull request #${merged.number})`);
  }
  return prs;
}
