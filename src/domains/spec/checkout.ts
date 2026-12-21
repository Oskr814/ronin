import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { agentUsersOn, asAgent, checkoutLease, type AgentUser } from '@platform/agents/agent-user.js';
import { leasedCloneAt } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import type { LiveCheckout } from '@platform/git/live-checkout.js';
import { updateSession, type SpecSession } from './store.js';
import { checkoutDirFor } from './paths.js';
import { readyLocalSpec, type LocalSpec } from './local.js';

export interface ReadyCheckout {
  checkout: LiveCheckout;
  base: string;
  // Its clone of the workspace's specs git (#1141), inside the checkout.
  local: LocalSpec;
}

// A clone of the product repo at its base, of a user of its own, that lives
// as long as the session: made the first time, the same one after (a
// restart keeps it, with its lease). The spec has no branch in the product
// repo: its own clone goes inside this one (local.ts). One of before #1141
// that wasn't migrated (specs.js migrate) can't go on.
export async function readyCheckout(db: Db, row: SpecSession): Promise<ReadyCheckout> {
  if (!row.specRepo) throw new Error('es un spec de antes de que se guardaran en ronin y no se migró (node dist/apps/cli/specs.js migrate)');

  const dir = checkoutDirFor(row.id);
  const repo = activeRepo().productRepoPath;
  if (row.checkout && (await host().fs.exists(join(dir, '.git')))) {
    const user = await checkoutLease(dir);
    if (!user && agentUsersOn()) throw new Error('el checkout del spec ya no tiene su usuario');
    const checkout = { dir, repo, user };
    const local = await readyLocalSpec(checkout, row);

    return { checkout, base: local.base, local };
  }

  const baseRef = activeRepo().worktreeBaseRef ?? config.worktreeBaseRef;
  const ref = baseRef.startsWith('origin/') ? baseRef : `origin/${baseRef}`;
  await host().exec('git', ['fetch', '--quiet', 'origin'], { cwd: repo });
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  // Without agents' users (a runner installed by hand), a worktree of ronin's own.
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
