import { rm } from 'node:fs/promises';
import { releaseCheckout } from '@platform/agents/agent-user.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import { dropAttachments } from './attachments.js';
import { checkoutDirFor, homeDirFor } from './paths.js';

// A closed spec's things in the runner go (#772): its checkout and its
// user, the agent's config and the attachments. In the session's repo
// (withProductRepo).
export async function cleanUp(sessionId: string): Promise<void> {
  const dir = checkoutDirFor(sessionId);
  try {
    await releaseCheckout(dir);
    await rm(dir, { recursive: true, force: true });
    // A worktree of ronin's own (without agents' users) leaves its entry in the repo.
    await host()
      .exec('git', ['worktree', 'prune'], { cwd: activeRepo().productRepoPath })
      .catch(() => {});
    await rm(homeDirFor(sessionId), { recursive: true, force: true });
    await dropAttachments(sessionId);
  } catch (error) {
    log.error(`spec ${sessionId}: no se pudo borrar lo que dejó`, error);
  }
}
