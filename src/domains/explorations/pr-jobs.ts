import { withCommands } from '@platform/commands/run-link.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import {
  claimTableroMentions,
  releaseTableroMentions,
  replyToAsker,
  settleTableroMention,
  tableroFichaComments,
  tableroGeneralComments,
} from '@platform/commands/mentions.js';
import { ensureAppWorktree } from '@domains/runtime/app.js';
import { loadMemory, memoryDirFor } from './memory.js';
import { batchOfBranch, commitAndPush, ensureBatchWorktree, explorationBranch, EXPLORATION_BRANCH_PREFIX, upsertExplorationPr } from './pr.js';
import { redoAfterImages } from './redo.js';
import { redoCommitChange } from './commit-changes.js';
import { developRequest } from './comments.js';
import type { ExplorationChange, FichaComment, ExploreWorkerRequest, PrComment } from './types.js';
import { fileComments, markExplorationReady, openExplorationChanges } from './change.js';
import { applyFeedback } from './feedback.js';
import { approveAndMerge } from './approve.js';
import { developNow } from './develop.js';
import { exploreWorkerBusy, launchExploreWorker } from './worker-launch.js';

// --- exploration PR maintenance, run from the tick ---

export async function processExplorationPr(pr: ExplorationChange): Promise<void> {
  const batch = batchOfBranch(pr.branch);
  if (!batch) return;
  // While the worker writes this branch, only what needs no commit: the
  // issue of a finding sent to development.
  const busy = await exploreWorkerBusy();
  // What was asked from the tablero (#446), taken now: while the worker
  // writes the branch, only sending to development.
  const repo = activeRepo().productRepo;
  const askedFicha = await claimTableroMentions((await tableroFichaComments(repo, pr.number)).filter((c) => !busy || developRequest(c.body) !== null));
  const askedGeneral = busy ? [] : await claimTableroMentions(await tableroGeneralComments(repo, pr.number, config.githubLogin));
  const comments: FichaComment[] = [...(await fileComments(pr.number)), ...askedFicha];
  try {
    await developNow(pr, batch, comments, !busy).catch((error) =>
      log.error(`exploración: no se pudo mandar a desarrollar desde el pull request #${pr.number}`, error),
    );
    if (busy) return;
    await withCommands(
      [...askedFicha, ...askedGeneral].map((c) => c.id),
      () => feedbackAndMerge(pr, batch, comments, askedGeneral),
    );
  } catch (error) {
    // The agent failed: what was asked from the tablero waits for the next pass, saying so.
    for (const c of [...askedFicha, ...askedGeneral]) await settleTableroMention(c, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    throw error;
  } finally {
    await releaseTableroMentions([...askedFicha, ...askedGeneral].map((c) => c.id));
  }
}

async function feedbackAndMerge(pr: ExplorationChange, batch: string, comments: FichaComment[], askedGeneral: PrComment[]): Promise<void> {
  const redo = await applyFeedback(pr, batch, comments, askedGeneral);
  if (redo.length > 0) {
    launchExploreWorker({ repo: activeRepo().productRepo, appName: redo[0].app, redo: { prNumber: pr.number, batch, items: redo } });
    return; // the worker now owns the branch; merging waits for the next tick
  }
  // PRs opened as drafts before batches were rolling.
  if (pr.draft) {
    await markExplorationReady(pr.number);
    log.info(`exploración: pull request #${pr.number} listo para revisar`);
    return;
  }
  if (pr.approved) await approveAndMerge(pr, batch);
}

// The redo half of the feedback, in the worker: new after images for the
// findings a reviewer asked to fix, committed to the PR, and a reply on
// each comment.
export async function redoAndPublish(redo: NonNullable<ExploreWorkerRequest['redo']>): Promise<void> {
  const batchDir = await ensureBatchWorktree(redo.batch);
  const done = new Set<string>();
  for (const app of [...new Set(redo.items.map((i) => i.app))]) {
    const items = redo.items.filter((i) => i.app === app);
    const codeDir = await ensureAppWorktree(app);
    for (const id of await redoAfterImages({ appName: app, codeDir, memoryDir: memoryDirFor(batchDir, app), requests: items })) done.add(`${app}/${id}`);
  }
  const redone: Array<{ id: string; titulo: string }> = [];
  for (const key of done) {
    const [app, id] = key.split('/');
    const meta = (await loadMemory(memoryDirFor(batchDir, app))).findings.find((f) => f.id === id);
    redone.push({ id, titulo: meta?.titulo ?? id });
  }
  if (redone.length > 0 && (await commitAndPush(batchDir, explorationBranch(redo.batch), redoCommitChange(redone))))
    await upsertExplorationPr(redo.batch, batchDir);
  for (const item of redo.items) {
    const ok = done.has(`${item.app}/${item.findingId}`);
    const body = ok
      ? `Rehice la imagen del después de ${item.findingId}; ya está en la ficha.`
      : `No pude rehacer la imagen del después de ${item.findingId}; el detalle está en el log del runner.`;
    await replyToAsker(redo.prNumber, { id: item.commentId, kind: item.kind ?? 'review' }, body).catch((error) =>
      log.error(`exploración: no se pudo responder el comentario ${item.commentId}`, error),
    );
  }
}

export async function explorationPrs(): Promise<ExplorationChange[]> {
  return openExplorationChanges({ branchPrefix: EXPLORATION_BRANCH_PREFIX });
}
