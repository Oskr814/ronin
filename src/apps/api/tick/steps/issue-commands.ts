// Commands on issues (/spike, /spec, /explore, /prototype), exploration PRs
// and the entries in Novedades.
import { markProcessed } from '@platform/state/processed-comments.js';
import { claimTableroMentions, isTableroMention, releaseTableroMentions, settleTableroMention } from '@platform/commands/mentions.js';
import { runJobs } from '@platform/workers/concurrency.js';
import { byPriority } from '@platform/workers/priority.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { commandTask } from '@domains/develop/prompts.js';
import { findIssueCommands, findWorkExplores } from '@domains/develop/spike.js';
import { launchPrototypeWorker } from '@domains/spec/issue-prototype.js';
import type { ExploreCandidate, PrototypeCandidate, SpecCandidate, SpikeCandidate } from '@domains/develop/types.js';
import { isQuotaWait, logQuotaWait } from '@platform/quotas/gate.js';
import { spikeBranch, branchIdOf } from '@domains/model/stack.js';
import { answerSpecCandidate, answerWorkSpecs } from '@domains/spec/spec-flow.js';
import { removeBranchCheckout } from '@platform/agents/branch-checkout.js';
import { explorationPrs, exploreWorkerBusy, launchExploreWorker, processExplorationPr } from '@domains/explorations/flow.js';
import type { DeployRecord } from '@domains/deploys/types.js';
import { updatesToWrite, writeUpdate } from '@domains/deploys/novedades/write.js';
import { concurrencyFor } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { JOB_CAPS, type TickJob, prJob, issueJob } from '../jobs.js';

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
        ...(candidate.appName ? { appName: candidate.appName } : {}),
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
    // 'spike' never opens a PR (see domains/develop/prompts.ts) so it never goes through
    // the merge-time worktree cleanup below — same reasoning as
    // discoverAssignedSpecs's own cleanup of planBranch.
    await removeBranchCheckout(spikeBranch(candidate.issueNumber)).catch(() => {});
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
  // A /spec the tablero queued on a work of another tracker before #772: answered with where to ask for it now.
  await answerWorkSpecs(activeRepo().productRepo).catch((error: unknown) =>
    log.info(`tick: no se pudieron responder los spec pedidos en trabajos, reintentando en el próximo tick: ${(error as Error).message}`),
  );
  const workExplores = await findWorkExplores(activeRepo().productRepo).catch((error: unknown) => {
    log.info(`tick: no se pudieron leer los /explore pedidos en trabajos, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  });
  return [
    ...candidates.map((c) => issueJob('spike', c.issueNumber, () => processSpikeCandidate(c))),
    // A /spec on GitHub (#772): it's a conversation in the tablero now, and the comment says so.
    ...specs.map((c) => issueJob('spec', c.issueNumber, () => answerSpecCandidate(c))),
    ...[...explores, ...workExplores]
      .slice(0, 1)
      .map((c) => issueJob('explore-launch', c.work ? branchIdOf(c.work.key) : c.issueNumber!, () => launchExploreCandidate(c), c.work?.key)),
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
    log.info(`issue ${candidate.work?.key ?? `#${candidate.issueNumber}`}: /explore esperando, ya hay una exploración corriendo en este repositorio`);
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
      ...(candidate.work ? { work: candidate.work } : {}),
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
    prJob('exploration-pr', pr.number, () => processExplorationPr(pr).catch((error) => log.error(`exploración: el pull request #${pr.number} falló`, error))),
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
