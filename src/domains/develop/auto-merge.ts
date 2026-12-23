import { githubClientOf, openPullsWithLabels } from '@platform/integrations/github/legacy-labels.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import type { PullRequestStatus } from '@domains/model/types.js';
import { getDb } from '@platform/db/db.js';
import {
  approvedHere,
  forgetOwnApproval,
  getAutoMergeDefaulted,
  getInternalReviews,
  getOwnApprovals,
  labelsImported,
  markLabelsImported,
  seedInternalReviews,
  setAutoMergeDefaulted,
  type OwnApproval,
} from '@platform/state/local-state.js';
import { publishQuietly } from '@platform/events/bus.js';
import { openQuestions } from '@platform/integrations/contract/change-body.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { workBranchOf } from '../model/stack.js';
import { autoMergePrs, importAutoMerge, setAutoMergeFlag } from '../model/pr-flags.js';
import type { AutoMergeAction } from './types.js';
import { commentOnPr, mergeApprovedPr, openPrs } from '@domains/model/repo-code.js';

// An open pull request, as auto-merge decides on it.
export interface AutoMergeCandidate {
  status: PullRequestStatus;
  conflicting: boolean;
}

// Auto-merge, ronin's take on GitHub's (an Enterprise/paid-plan feature):
// the PR is merged as soon as it's approved and its checks are green. It's
// kept in the model (#970, domains/model/pr-flags.ts), on or off from the
// tablero. ronin doesn't use GitHub's labels: ronin:auto-merge was read
// once, into the model (importLabels), and putting it on or taking it off
// by hand changes nothing. sweepAutoMerge
// does the merging, every tick. See docs/DESIGN.md §13.
//
// Like GitHub's, it turns itself off (and tells the PR) when the PR
// conflicts with its base or the merge itself fails; anything else that's
// missing (the approval, CI) it just waits for. A slice PR of ronin's waits
// for its conflicts too (#1231): turned off, it stayed off after ronin
// resolved them, approved and green, and nobody merged it.
//
// ronin's own slice PRs get it by default (the repo's `autoMerge` in
// repos.json, on unless set to false): an approval is then all it takes. Spec and
// exploration PRs are left out, since each has its own merge — see
// autoMergeNewSlicePrs.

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
// `root`: the repo's main branch; a PR of ronin's on another one, a work's
// that was delegated on it (#1040), waits for it to land there.
export function autoMergeBlockers(
  candidate: Pick<AutoMergeCandidate, 'status' | 'conflicting'>,
  openPrsByHead: Map<string, number>,
  internalReviewed: Record<string, string> = {},
  internalFailed: Record<string, string> = {},
  ownApprovals: Record<string, OwnApproval> = {},
  root?: string,
): AutoMergeBlockers {
  const pr = candidate.status;
  const slice = workBranchOf(pr.headRefName) !== null;
  // A slice of ronin's keeps it on (#1231): it waits for the conflicts to be
  // resolved (ronin resolves them when asked) and then merges, without
  // anyone having to turn it on again.
  if (candidate.conflicting && !slice) return { disable: `tiene conflictos con \`${pr.baseRefName}\``, waits: [] };
  const waits: string[] = [];
  if (candidate.conflicting) waits.push(`que se resuelvan los conflictos con \`${pr.baseRefName}\``);
  if (pr.isDraft) waits.push('que deje de ser draft');
  const below = openPrsByHead.get(pr.baseRefName);
  if (below !== undefined && below !== pr.number) waits.push(`que se mergee #${below}, que está abajo en el stack`);
  else if (root && pr.baseRefName !== root && slice) waits.push(`que \`${pr.baseRefName}\` llegue a \`${root}\``);
  if (pr.reviewDecision === 'CHANGES_REQUESTED') waits.push('que se resuelvan los cambios pedidos y lo aprueben');
  else if (pr.reviewDecision !== 'APPROVED' && !approvedHere(ownApprovals, pr)) waits.push('una aprobación');
  if (pr.checksPending) waits.push('que terminen los checks');
  else if (!pr.checksPassing) waits.push('que pasen los checks que están fallando');
  else if (!pr.mergeable) waits.push('que GitHub lo dé por mergeable');
  if (slice) {
    if (internalReviewed[pr.number] !== pr.headRefOid && internalFailed[pr.number] !== pr.headRefOid) waits.push('la review interna de ronin');
    if (openQuestions(pr.body)) waits.push('que se respondan las preguntas de la descripción');
  }
  return { waits };
}

export const rootBranchName = (): string | undefined => (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef)?.replace(/^origin\//, '');

export function headIndex(candidates: AutoMergeCandidate[]): Map<string, number> {
  return new Map(candidates.map((c) => [c.status.headRefName, c.status.number]));
}

// Merges every PR with auto-merge on that's ready, and turns it off on the
// ones that can't be merged anymore. Costs one `gh pr list` per tick. Only
// a merge or a turn-off is said on the PR; waiting is just logged, every
// tick, so the PR doesn't fill up with "still waiting".
export async function sweepAutoMerge(): Promise<boolean> {
  await importLabels();
  const candidates = await openPrs();
  const on = await autoMergePrs(getDb(), activeRepo().productRepo);
  if (activeRepo().autoMerge !== false) await autoMergeNewSlicePrs(candidates, on);
  const turnedOn = candidates.filter((c) => on.has(c.status.number));
  if (turnedOn.length === 0) return false;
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
  let merged = false;
  for (const candidate of turnedOn) {
    const prNumber = candidate.status.number;
    const blockers = autoMergeBlockers(candidate, heads, reviewed, failed, own, rootBranchName());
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
      if (own[prNumber]) await mergeApprovedPr(prNumber, { here: own[prNumber], admin: activeRepo().mergeAsAdmin === true });
      else await mergeApprovedPr(prNumber);
      log.info(`auto-merge pull request #${prNumber}: mergeado`);
      tellMerged(prNumber);
      // What came of it (#739) is noted when its work sees it merged (syncMergedSlices).
      if (own[prNumber])
        await forgetOwnApproval(prNumber).catch((error) => log.error(`auto-merge pull request #${prNumber}: no se pudo olvidar su aprobación`, error));
    } catch (error) {
      log.error(`auto-merge pull request #${prNumber}: el merge falló`, error);
      await turnOff(prNumber, `el merge falló (${(error as Error).message.split('\n')[0].slice(0, 300)})`);
      continue;
    }
    merged = true;
    await commentOnPr(prNumber, renderAutoMerged(), 'auto-merged').catch((error) =>
      log.error(`auto-merge pull request #${prNumber}: mergeado, pero no se pudo avisar en el pull request`, error),
    );
  }

  return merged;
}

// The dashboard shows it merged at once, without waiting for the tick that notes it (#1171).
const tellMerged = (prNumber: number) => publishQuietly(getDb(), { type: 'github', repo: activeRepo().productRepo, numbers: [prNumber], merged: true });

// Personal mode (#658): no auto-merge sweep, as the repo's PRs may be a team
// ronin's too (#592); only the PRs the dev approved in ronin, which is how
// they asked for the merge. Merged once ready, on the head approved; the
// approval of one closed or merged by hand is forgotten. Without anything
// approved there, not a single call to GitHub.
export async function sweepOwnApproved(): Promise<boolean> {
  const own = await getOwnApprovals();
  if (Object.keys(own).length === 0) return false;
  const candidates = await openPrs();
  const open = new Set(candidates.map((c) => c.status.number));
  for (const n of Object.keys(own).map(Number)) if (!open.has(n)) await forgetOwnApproval(n);
  const heads = headIndex(candidates);
  const { reviewed, failed } = await getInternalReviews();
  let merged = false;
  for (const candidate of candidates.filter((c) => approvedHere(own, c.status))) {
    const prNumber = candidate.status.number;
    const blockers = autoMergeBlockers(candidate, heads, reviewed, failed, own, rootBranchName());
    if (blockers.disable || blockers.waits.length > 0) {
      log.info(`aprobado en ronin, pull request #${prNumber}: esperando ${blockers.disable ?? blockers.waits.join(', ')}`);
      continue;
    }
    try {
      await mergeApprovedPr(prNumber, { here: own[prNumber], admin: activeRepo().mergeAsAdmin === true });
    } catch (error) {
      log.error(`aprobado en ronin, pull request #${prNumber}: el merge falló`, error);
      continue;
    }
    merged = true;
    log.info(`aprobado en ronin, pull request #${prNumber}: mergeado`);
    tellMerged(prNumber);
    await forgetOwnApproval(prNumber).catch((error) => log.error(`aprobado en ronin, pull request #${prNumber}: no se pudo olvidar su aprobación`, error));
  }

  return merged;
}

// The label a PR had to be merged as soon as it's approved and green,
// before the model kept it (#970): only the import below reads it, and
// ronin doesn't write it.
const LEGACY_AUTO_MERGE_LABEL = 'ronin:auto-merge';

// The PRs that had ronin:auto-merge before the model kept it (#970): read
// once per repo, the first sweep after the update, and never again. What
// the model already has (turned off from the tablero in between) stays.
// Labels are GitHub's and not the contract's: read with the client of the
// repo's GitHub connection (integrations/github/legacy-labels.ts); another
// integration never had them.
async function importLabels(): Promise<void> {
  if (await labelsImported('auto-merge')) return;
  const repo = activeRepo().productRepo;
  const client = githubClientOf((await codeOf(repo)).code);
  const pulls = client ? await openPullsWithLabels(client, repo) : [];
  const labeled = pulls.filter((p) => p.labels.includes(LEGACY_AUTO_MERGE_LABEL)).map((p) => p.number);
  await importAutoMerge(getDb(), repo, labeled);
  await markLabelsImported('auto-merge');
  log.info(`auto-merge: ${labeled.length} pull request(s) con el label pasaron al modelo`);
}

// Turns it on in the model: the tablero shows it, GitHub doesn't (#970).
// `by`: who asked, null for ronin.
export async function turnOnAutoMerge(prNumber: number, by: string | null): Promise<void> {
  await setAutoMergeFlag(getDb(), activeRepo().productRepo, prNumber, true, by);
}

async function turnOffAutoMerge(prNumber: number): Promise<void> {
  await setAutoMergeFlag(getDb(), activeRepo().productRepo, prNumber, false, null);
}

// Turns it on for each slice PR the first time it's seen open, once:
// turning it off from the tablero sticks. A PR that already conflicts is
// recorded without it, as the tablero would refuse it. The first run only
// records the open ones, so turning this on doesn't merge what was already
// waiting for review. `on` (the PRs with it on) is updated in place.
export async function autoMergeNewSlicePrs(candidates: AutoMergeCandidate[], on: Set<number>): Promise<void> {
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
    if (on.has(prNumber) || candidate.conflicting) continue;
    try {
      await turnOnAutoMerge(prNumber, null);
      on.add(prNumber);
      log.info(`auto-merge pull request #${prNumber}: activado por defecto`);
    } catch (error) {
      failed.add(prNumber);
      log.error(`auto-merge pull request #${prNumber}: no se pudo activar por defecto`, error);
    }
  }
  await setAutoMergeDefaulted(open.filter((n) => !failed.has(n)));
}

async function turnOff(prNumber: number, reason: string): Promise<void> {
  try {
    await turnOffAutoMerge(prNumber);
    await commentOnPr(prNumber, renderAutoMergeDisabled(reason), 'auto-merge-off', { again: true });
    log.info(`auto-merge pull request #${prNumber}: desactivado, ${reason}`);
  } catch (error) {
    log.error(`auto-merge pull request #${prNumber}: no se pudo desactivar (${reason})`, error);
  }
}

// Turned on or off in the model, and what to answer: asked from the
// tablero (#446) by `by`, answered there. `refused`: it couldn't be turned on.
export async function setAutoMerge(prNumber: number, action: AutoMergeAction, by: string | null = null): Promise<{ reply: string; refused: boolean }> {
  if (action === 'off') {
    await turnOffAutoMerge(prNumber);
    return { reply: renderAutoMergeOff(), refused: false };
  }
  const candidates = await openPrs();
  const candidate = candidates.find((c) => c.status.number === prNumber);
  const blockers = candidate ? autoMergeBlockers(candidate, headIndex(candidates)) : { disable: 'ya no está abierto', waits: [] };
  if (!blockers.disable) await turnOnAutoMerge(prNumber, by);
  return { reply: renderAutoMergeOn(blockers), refused: Boolean(blockers.disable) };
}

// --- replies ---

export function renderAutoMergeOn(blockers: AutoMergeBlockers): string {
  const cancel = 'Para cancelarlo, desactívalo desde el tablero.';
  if (blockers.disable) {
    return `⚠️ No activé el auto-merge: este pull request ${blockers.disable}. Cuando esté resuelto, vuelve a pedirlo desde el tablero.`;
  }
  const status = blockers.waits.length === 0 ? 'Ya está aprobado y en verde: lo mergeo en el próximo tick.' : `Falta: ${blockers.waits.join(', ')}.`;
  return `🔀 Auto-merge activado: mergeo este pull request apenas esté aprobado y con los checks en verde. ${status} ${cancel}`;
}

export function renderAutoMergeOff(): string {
  return `Auto-merge desactivado: este pull request no se va a mergear solo. Para volver a activarlo, pídelo desde el tablero.`;
}

export function renderAutoMerged(): string {
  return '✅ Mergeado por auto-merge: estaba aprobado y con los checks en verde.';
}

export function renderAutoMergeDisabled(reason: string): string {
  return `⚠️ Desactivé el auto-merge de este pull request: ${reason}. Cuando esté resuelto, vuelve a pedirlo desde el tablero.`;
}
