import { markProcessed } from '@platform/state/processed-comments.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { log } from '@platform/logger.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';
import { settleTableroMention } from '@platform/commands/mentions.js';
import type { ExploreFocus } from './plan.js';
import type { RedoItem } from './feedback.js';

// --- the worker process and its lock ---

export interface ExploreWorkerRequest {
  repo: string;
  appName: string;
  maxFunctions?: number;
  // Where to look, from Explorar ahora (#376). An /explore's is its issue's
  // request, read by the worker when it starts (issueFocus).
  focus?: ExploreFocus;
  // The /explore comment that asked for it, to answer and react to.
  // `commands`: the ones asked from the tablero (#446), answered there. On
  // a work of another tracker (#501, B7e), only from the tablero: no
  // number, and the work its focus comes from.
  trigger?: { issueNumber: number | null; work?: { key: string; ref: ExternalRef; text?: string }; commentIds: number[]; commands?: number[] };
  // Nightly runs stop starting new functions once the window closes; one
  // from the dashboard, once its time cap is up.
  until?: string;
  // Who started it from the dashboard (#155), for the run's record.
  by?: string;
  // Instead of a run: redo the after images reviewers asked for.
  redo?: { prNumber: number; batch: string; items: RedoItem[] };
}

const lock = () => worktreeLock(`explore-${activeRepo().productRepo.replaceAll('/', '-')}`);

export function exploreWorkerBusy(): Promise<boolean> {
  return lock().busy();
}

export function acquireExploreLock(): Promise<boolean> {
  return lock().acquire();
}

export function releaseExploreLock(): Promise<void> {
  return lock().release();
}

// Starts the worker detached from the tick — see worker-launch.ts.
export function launchExploreWorker(request: ExploreWorkerRequest): void {
  const pid = launchWorker('domains/explorations/worker', request);
  log.info(`exploración: worker lanzado para ${request.appName} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

export async function reactToTrigger(trigger: ExploreWorkerRequest['trigger'], error?: string): Promise<void> {
  if (!trigger) return;
  for (const id of trigger.commentIds) await markProcessed({ id, kind: 'issue' }).catch(() => {});
  for (const id of trigger.commands ?? []) await settleTableroMention({ id }, error ? { error } : {}).catch(() => {});
}

// Who asked for a focused run, to answer: the first comment, or the command from the tablero.
export const triggerAsker = (trigger: NonNullable<ExploreWorkerRequest['trigger']>): { id: number; kind: 'issue' | 'command' } =>
  trigger.commentIds.length ? { id: trigger.commentIds[0], kind: 'issue' } : { id: trigger.commands![0], kind: 'command' };
