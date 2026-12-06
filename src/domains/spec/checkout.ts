import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { agentUsersOn, asAgent, checkoutLease, type AgentUser } from '@platform/agents/agent-user.js';
import { leasedCloneAt } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import { headSha, type LiveCheckout } from '@platform/git/live-checkout.js';
import { updateSession, type SpecSession } from './store.js';
import { checkoutDirFor } from './paths.js';
import { startRef } from './branch.js';

// The spec's branch, in a clone of a user of its own that lives as long as
// the session: made the first time, the same one after (a restart keeps
// it, with its lease). Where it starts: startRef.
export async function readyCheckout(db: Db, row: SpecSession): Promise<{ checkout: LiveCheckout; base: string }> {
  const dir = checkoutDirFor(row.id);
  const repo = activeRepo().productRepoPath;
  if (row.checkout && (await host().fs.exists(join(dir, '.git')))) {
    const user = await checkoutLease(dir);
    if (!user && agentUsersOn()) throw new Error('el checkout del spec ya no tiene su usuario');
    const checkout = { dir, repo, user };

    return { checkout, base: row.baseSha ?? (await headSha(checkout)) };
  }

  await host().exec('git', ['fetch', '--quiet', 'origin'], { cwd: repo });
  const onOrigin = await host()
    .exec('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${row.branch}`], { cwd: repo })
    .then(
      () => true,
      () => false,
    );
  const ref = startRef({ branch: row.branch, onOrigin, published: row.headSha !== null, baseRef: activeRepo().worktreeBaseRef ?? config.worktreeBaseRef });
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  // Without agents' users (a runner installed by hand), a worktree of ronin's own.
  let user: AgentUser | null = null;
  if (agentUsersOn()) user = await leasedCloneAt(dir, ref, `spec ${row.issueKey}`);
  else await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: repo });
  const checkout = { dir, repo, user };
  await git(checkout, ['checkout', '--quiet', '-B', row.branch]);
  const base = await headSha(checkout);
  await updateSession(db, row.id, { checkout: dir, baseSha: base });

  return { checkout, base };
}

export async function git(c: LiveCheckout, args: string[]): Promise<string> {
  const opts = { cwd: c.dir };

  return (await host().exec('git', args, c.user ? asAgent(c.user, opts) : opts)).stdout;
}
