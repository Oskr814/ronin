import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { CommentKind } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';

// `update` moves a preview that's up to its PR's new head (updatePreview):
// nobody asked for it in a comment, so it answers on the PR.
export type PreviewWorkerRequest =
  | {
      repo: string;
      prNumber: number;
      action: 'up' | 'stop';
      // What followed the command: an app and/or what the data should look
      // like — see resolvePreviewArgs.
      args?: string;
      // The /preview comment, to answer in its own place; or the command
      // asked from the tablero (#446), to answer there.
      comment?: { id: number; kind: CommentKind };
      command?: string;
    }
  | { repo: string; prNumber: number; action: 'update' };

export function launchPreviewWorker(request: PreviewWorkerRequest): void {
  const pid = launchWorker('domains/previews/worker', request);
  log.info(`preview: worker lanzado para el pull request #${request.prNumber} (${request.action}, ${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

// Its own directory name, so neither sweepOrphanedWorktrees (ronin-<n>-…)
// nor exploration (app-<name>) ever touches it.
const PREVIEW_DIR_RE = /^preview-pr-(\d+)$/;

export function previewDirFor(prNumber: number): string {
  return join(activeRepo().worktreeBasePath, `preview-pr-${prNumber}`);
}

export function previewPrFromDirName(name: string): number | null {
  const match = name.match(PREVIEW_DIR_RE);
  return match ? Number(match[1]) : null;
}

export async function previewDirs(): Promise<number[]> {
  try {
    return (await host().fs.readdir(activeRepo().worktreeBasePath)).flatMap((name) => {
      const pr = previewPrFromDirName(name);
      return pr === null ? [] : [pr];
    });
  } catch {
    return [];
  }
}

// One worker per PR at a time: a second /preview while the first is still
// installing would fight it over the same worktree and stack.
const lock = (prNumber: number) => worktreeLock(`preview-pr-${prNumber}`);

export function previewWorkerBusy(prNumber: number): Promise<boolean> {
  return lock(prNumber).busy();
}

export function acquirePreviewLock(prNumber: number): Promise<boolean> {
  return lock(prNumber).acquire();
}

export function releasePreviewLock(prNumber: number): Promise<void> {
  return lock(prNumber).release();
}
