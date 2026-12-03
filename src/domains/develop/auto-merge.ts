import { markProcessed } from '@platform/state/processed-comments.js';
import {
  addIssueLabel,
  commentOnSpecPr,
  listOpenPrsForAutoMerge,
  mergePullRequest,
  removeIssueLabel,
  replyToComment,
  type AutoMergeCandidate,
  type Comment,
} from '@platform/github/github.js';
import { config, LABEL_AUTO_MERGE } from '@platform/config/config.js';
import {
  approvedHere,
  forgetOwnApproval,
  getAutoMergeDefaulted,
  getInternalReviews,
  getOwnApprovals,
  seedInternalReviews,
  setAutoMergeDefaulted,
  type OwnApproval,
} from '@platform/state/local-state.js';
import { openQuestions } from '@platform/github/pr-body.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { sliceIndexFromBranch, workBranchOf } from '../slices/stack.js';
import { noteMergedChange } from '../autonomy/outcomes.js';
import type { AutoMergeAction } from './types.js';

// `@ronin-agent /auto-merge` on a PR, ronin's take on GitHub's auto-merge
// (an Enterprise/paid-plan feature): the PR is merged as soon as it's
// approved and its checks are green. The ronin:auto-merge label is the whole
// state — the command only puts it on or takes it off, a human can set it by
// hand, and removing it cancels. sweepAutoMerge does the merging, every
// tick. See docs/DESIGN.md §13.
//
// Like GitHub's, it turns itself off (label removed, PR told) when the PR
// conflicts with its base or the merge itself fails; anything else that's
// missing (the approval, CI) it just waits for.
//
// ronin's own slice PRs get the label by default (the repo's `autoMerge` in
// repos.json, on unless set to false): an approval is then all it takes. Spec and
// exploration PRs are left out, since each has its own merge — see
// labelNewSlicePrs.

export interface AutoMergeBlockers {
  // Why it has to be turned off, if it does.
  disable?: string;
  // What it's still waiting for; empty means it can merge.
  waits: string[];
}

// `openPrsByHead`: every open PR's head branch → its number, to tell a PR
// stacked on another one (its base is that one's branch) — merging it now
// would land it in that branch, not in the root. `internalReviewed`: per
// PR, the head its internal review (#194, domains/review/internal.ts) is
// done with — a slice PR waits for the one of its head, and for the
// questions it left in the description to be answered. `internalFailed`:
// the head it failed on, which it doesn't wait for (#491): the tablero says
// it didn't run, and someone can ask for it again. `ownApprovals`: the ones
// given in ronin (#658), an approval while the PR is on their head.
export function autoMergeBlockers(
  candidate: Pick<AutoMergeCandidate, 'status' | 'conflicting'>,
  openPrsByHead: Map<string, number>,
  internalReviewed: Record<string, string> = {},
  internalFailed: Record<string, string> = {},
  ownApprovals: Record<string, OwnApproval> = {},
): AutoMergeBlockers {
  const pr = candidate.status;
  if (candidate.conflicting) return { disable: `tiene conflictos con \`${pr.baseRefName}\``, waits: [] };
  const waits: string[] = [];
  if (pr.isDraft) waits.push('que deje de ser draft');
  const below = openPrsByHead.get(pr.baseRefName);
  if (below !== undefined && below !== pr.number) waits.push(`que se mergee #${below}, que está abajo en el stack`);
  if (pr.reviewDecision === 'CHANGES_REQUESTED') waits.push('que se resuelvan los cambios pedidos y lo aprueben');
  else if (pr.reviewDecision !== 'APPROVED' && !approvedHere(ownApprovals, pr)) waits.push('una aprobación');
  if (pr.checksPending) waits.push('que terminen los checks');
  else if (!pr.checksPassing) waits.push('que pasen los checks que están fallando');
  else if (!pr.mergeable) waits.push('que GitHub lo dé por mergeable');
  if (workBranchOf(pr.headRefName) !== null) {
    if (internalReviewed[pr.number] !== pr.headRefOid && internalFailed[pr.number] !== pr.headRefOid) waits.push('la review interna de ronin');
    if (openQuestions(pr.body)) waits.push('que se respondan las preguntas de la descripción');
  }
  return { waits };
}

function headIndex(candidates: AutoMergeCandidate[]): Map<string, number> {
  return new Map(candidates.map((c) => [c.status.headRefName, c.status.number]));
}

// Merges every labeled PR that's ready, and turns auto-merge off on the
// ones that can't be merged anymore. Costs one `gh pr list` per tick. Only
// a merge or a turn-off is said on the PR; waiting is just logged, every
// tick, so the PR doesn't fill up with "still waiting".
export async function sweepAutoMerge(): Promise<void> {
  const candidates = await listOpenPrsForAutoMerge();
  if (activeRepo().autoMerge !== false) await labelNewSlicePrs(candidates);
  const labeled = candidates.filter((c) => c.labels.includes(LABEL_AUTO_MERGE));
  if (labeled.length === 0) return;
  const heads = headIndex(candidates);
  // The slice PRs already open when the internal review arrived don't wait
  // for it (seedInternalReviews): only new work goes through it.
  let internal = await getInternalReviews();
  if (!internal.seeded) {
    await seedInternalReviews(candidates.filter((c) => workBranchOf(c.status.headRefName) !== null).map((c) => c.status));
    internal = await getInternalReviews();
  }
  const { reviewed, failed } = internal;
  const own = await getOwnApprovals();
  for (const candidate of labeled) {
    const prNumber = candidate.status.number;
    const blockers = autoMergeBlockers(candidate, heads, reviewed, failed, own);
    if (blockers.disable) {
      await turnOff(prNumber, blockers.disable);
      continue;
    }
    if (blockers.waits.length > 0) {
      log.info(`auto-merge pull request #${prNumber}: esperando ${blockers.waits.join(', ')}`);
      continue;
    }
    try {
      // Approved in ronin (#658): the merge counts it on its head, as admin if the repo says so.
      if (own[prNumber]) await mergePullRequest(prNumber, { here: own[prNumber], admin: activeRepo().mergeAsAdmin === true });
      else await mergePullRequest(prNumber);
      log.info(`auto-merge pull request #${prNumber}: mergeado`);
      // What came of a change of ronin's (#739): a portal request's is noted
      // again, with its technical proposal, when its request sees it merged.
      const head = candidate.status.headRefName;
      if (workBranchOf(head) !== null || sliceIndexFromBranch(head) !== null) await noteMergedChange({ pr: prNumber, source: 'issue' });
      if (own[prNumber])
        await forgetOwnApproval(prNumber).catch((error) => log.error(`auto-merge pull request #${prNumber}: no se pudo olvidar su aprobación`, error));
    } catch (error) {
      log.error(`auto-merge pull request #${prNumber}: el merge falló`, error);
      await turnOff(prNumber, `el merge falló (${(error as Error).message.split('\n')[0].slice(0, 300)})`);
      continue;
    }
    await commentOnSpecPr(prNumber, renderAutoMerged()).catch((error) =>
      log.error(`auto-merge pull request #${prNumber}: mergeado, pero no se pudo avisar en el pull request`, error),
    );
  }
}

// Personal mode (#658): no label sweep, as the repo's PRs may be a team
// ronin's too (#592); only the PRs the dev approved in ronin, which is how
// they asked for the merge. Merged once ready, on the head approved; the
// approval of one closed or merged by hand is forgotten. Without anything
// approved there, not a single call to GitHub.
export async function sweepOwnApproved(): Promise<void> {
  const own = await getOwnApprovals();
  if (Object.keys(own).length === 0) return;
  const candidates = await listOpenPrsForAutoMerge();
  const open = new Set(candidates.map((c) => c.status.number));
  for (const n of Object.keys(own).map(Number)) if (!open.has(n)) await forgetOwnApproval(n);
  const heads = headIndex(candidates);
  const { reviewed, failed } = await getInternalReviews();
  for (const candidate of candidates.filter((c) => approvedHere(own, c.status))) {
    const prNumber = candidate.status.number;
    const blockers = autoMergeBlockers(candidate, heads, reviewed, failed, own);
    if (blockers.disable || blockers.waits.length > 0) {
      log.info(`aprobado en ronin, pull request #${prNumber}: esperando ${blockers.disable ?? blockers.waits.join(', ')}`);
      continue;
    }
    try {
      await mergePullRequest(prNumber, { here: own[prNumber], admin: activeRepo().mergeAsAdmin === true });
    } catch (error) {
      log.error(`aprobado en ronin, pull request #${prNumber}: el merge falló`, error);
      continue;
    }
    log.info(`aprobado en ronin, pull request #${prNumber}: mergeado`);
    await forgetOwnApproval(prNumber).catch((error) => log.error(`aprobado en ronin, pull request #${prNumber}: no se pudo olvidar su aprobación`, error));
  }
}

// Puts the label on each slice PR the first time it's seen open, once:
// taking it off by hand or with `/auto-merge off` sticks. A PR that already
// conflicts is recorded without it, as the command would refuse it. The
// first run only records the open ones, so turning this on doesn't merge
// what was already waiting for review. `candidates` is updated in place.
export async function labelNewSlicePrs(candidates: AutoMergeCandidate[]): Promise<void> {
  const slices = candidates.filter((c) => workBranchOf(c.status.headRefName) !== null);
  const seen = await getAutoMergeDefaulted();
  const open = slices.map((c) => c.status.number);
  if (seen === undefined) {
    await setAutoMergeDefaulted(open);
    return;
  }
  const done = new Set(seen);
  const fresh = slices.filter((c) => !done.has(c.status.number));
  if (fresh.length === 0 && seen.length === open.length) return;
  const failed = new Set<number>();
  for (const candidate of fresh) {
    const prNumber = candidate.status.number;
    if (candidate.labels.includes(LABEL_AUTO_MERGE) || candidate.conflicting) continue;
    try {
      await addIssueLabel(prNumber, LABEL_AUTO_MERGE);
      candidate.labels.push(LABEL_AUTO_MERGE);
      log.info(`auto-merge pull request #${prNumber}: activado por defecto`);
    } catch (error) {
      failed.add(prNumber);
      log.error(`auto-merge pull request #${prNumber}: no se pudo poner el label por defecto`, error);
    }
  }
  await setAutoMergeDefaulted(open.filter((n) => !failed.has(n)));
}

async function turnOff(prNumber: number, reason: string): Promise<void> {
  try {
    await removeIssueLabel(prNumber, LABEL_AUTO_MERGE);
    await commentOnSpecPr(prNumber, renderAutoMergeDisabled(reason, config.githubLogin));
    log.info(`auto-merge pull request #${prNumber}: desactivado, ${reason}`);
  } catch (error) {
    log.error(`auto-merge pull request #${prNumber}: no se pudo desactivar (${reason})`, error);
  }
}

// The command itself: puts the label on or off and answers in the comment's
// own place with what the merge is still waiting for — or, for a PR that
// already conflicts, why it wasn't turned on. It's marked done last,
// so a failure halfway is retried next tick (adding or removing the label
// twice is harmless).
export async function applyAutoMergeCommand(prNumber: number, comment: Pick<Comment, 'id' | 'kind'>, action: AutoMergeAction): Promise<void> {
  await replyToComment(prNumber, comment, (await setAutoMerge(prNumber, action)).reply);
  await markProcessed(comment);
}

// The label put on or taken off, and what to answer: also for what's asked
// from the tablero (#446), answered there. `refused`: it couldn't be turned on.
export async function setAutoMerge(prNumber: number, action: AutoMergeAction): Promise<{ reply: string; refused: boolean }> {
  const login = config.githubLogin;
  if (action === 'off') {
    await removeIssueLabel(prNumber, LABEL_AUTO_MERGE).catch((error) => {
      // gh fails when the label isn't on the PR: that's already "off".
      log.info(`auto-merge pull request #${prNumber}: sacar el label falló, lo doy por apagado (${(error as Error).message.split('\n')[0]})`);
    });
    return { reply: renderAutoMergeOff(login), refused: false };
  }
  const candidates = await listOpenPrsForAutoMerge();
  const candidate = candidates.find((c) => c.status.number === prNumber);
  const blockers = candidate ? autoMergeBlockers(candidate, headIndex(candidates)) : { disable: 'ya no está abierto', waits: [] };
  if (!blockers.disable) await addIssueLabel(prNumber, LABEL_AUTO_MERGE);
  return { reply: renderAutoMergeOn(blockers, login), refused: Boolean(blockers.disable) };
}

// --- replies ---

export function renderAutoMergeOn(blockers: AutoMergeBlockers, login: string): string {
  const cancel = `Para cancelarlo: \`@${login} /auto-merge off\`, o saca el label \`${LABEL_AUTO_MERGE}\`.`;
  if (blockers.disable) {
    return `⚠️ No activé el auto-merge: este pull request ${blockers.disable}. Cuando esté resuelto, vuelve a pedir \`@${login} /auto-merge\`.`;
  }
  const status = blockers.waits.length === 0 ? 'Ya está aprobado y en verde: lo mergeo en el próximo tick.' : `Falta: ${blockers.waits.join(', ')}.`;
  return `🔀 Auto-merge activado: mergeo este pull request apenas esté aprobado y con los checks en verde. ${status} ${cancel}`;
}

export function renderAutoMergeOff(login: string): string {
  return `Auto-merge desactivado: este pull request no se va a mergear solo. Para volver a activarlo: \`@${login} /auto-merge\`.`;
}

export function renderAutoMerged(): string {
  return '✅ Mergeado por auto-merge: estaba aprobado y con los checks en verde.';
}

export function renderAutoMergeDisabled(reason: string, login: string): string {
  return `⚠️ Desactivé el auto-merge de este pull request: ${reason}. Cuando esté resuelto, vuelve a pedir \`@${login} /auto-merge\`.`;
}
