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
import { readyLocalSpec, type LocalSpec } from './local.js';

export interface ReadyCheckout {
  checkout: LiveCheckout;
  base: string;
  // A spec in the workspace's specs git (#1141): its clone, inside the checkout.
  local: LocalSpec | null;
}

// The spec's branch, in a clone of a user of its own that lives as long as
// the session: made the first time, the same one after (a restart keeps
// it, with its lease). Where it starts: startRef. A spec in the specs git
// (#1141) has no branch in the product repo: its clone is at the repo's
// base, and the spec's own clone goes inside it (local.ts).
export async function readyCheckout(db: Db, row: SpecSession): Promise<ReadyCheckout> {
  const dir = checkoutDirFor(row.id);
  const repo = activeRepo().productRepoPath;
  if (row.checkout && (await host().fs.exists(join(dir, '.git')))) {
    const user = await checkoutLease(dir);
    if (!user && agentUsersOn()) throw new Error('el checkout del spec ya no tiene su usuario');
    const checkout = { dir, repo, user };
    const local = row.specRepo ? await readyLocalSpec(checkout, row) : null;

    return { checkout, base: local?.base ?? row.baseSha ?? (await headSha(checkout)), local };
  }
  const baseRef = activeRepo().worktreeBaseRef ?? config.worktreeBaseRef;
  if (row.specRepo) return readyLocal(db, row, dir, baseRef.startsWith('origin/') ? baseRef : `origin/${baseRef}`);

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

  return { checkout, base, local: null };
}

async function readyLocal(db: Db, row: SpecSession, dir: string, ref: string): Promise<ReadyCheckout> {
  const repo = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', '--quiet', 'origin'], { cwd: repo });
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  let user: AgentUser | null = null;
  if (agentUsersOn()) user = await leasedCloneAt(dir, ref, `spec ${row.issueKey}`);
  else await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: repo });
  const checkout = { dir, repo, user };
  const local = await readyLocalSpec(checkout, row);
  await updateSession(db, row.id, { checkout: dir, baseSha: local.base });

  return { checkout, base: local.base, local };
}

export async function git(c: LiveCheckout, args: string[]): Promise<string> {
  const opts = { cwd: c.dir };

  return (await host().exec('git', args, c.user ? asAgent(c.user, opts) : opts)).stdout;
}
