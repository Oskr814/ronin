import { markProcessed } from '@platform/state/processed-comments.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { log } from '@platform/logger.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';
import { settleTableroMention } from '@platform/commands/mentions.js';
import type { ExploreFocus, RedoItem, ExploreWorkerRequest } from './types.js';

// --- the worker process and its lock ---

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
