import type { RepoEntry } from '@platform/agents/repo-context.js';
import { usageHistory } from '@platform/claude/claude-usage.js';
import { computeSubscription, type Subscription } from './subscription.js';
import { accountsView } from '../workspaces/claude-accounts.js';

// GET /api/metrics/subscription?workspace=<slug>[&account=<account>] (#234,
// admins only): the use of the plan of each Claude account the workspace's
// repos run on, computed by domains/metrics/subscription.ts from the quota's
// history. Only the accounts of the repos the session sees in that
// workspace: one used only by other repos isn't there, asked by name either.
// The accounts are those of Ajustes → Workspaces.

export interface SubscriptionScope {
  // The workspace shown, and its repos the session sees.
  workspace: string;
  repos: string[];
  // Every repo of the installation, to know which accounts they run on.
  entries: RepoEntry[];
  // Every workspace with its repos, to tell who else uses an account.
  workspaces: Array<{ slug: string; repos: string[] }>;
  // The workspaces the session sees, by slug, with their names.
  seen: Array<{ slug: string; name: string }>;
}

// Who else uses an account: the names of the workspaces the session sees,
// and how many it doesn't.
export interface SharedWith {
  names: string[];
  others: number;
}

export type SubscriptionAccount = Subscription & { sharedWith: SharedWith };

export async function subscriptionView(
  scope: SubscriptionScope,
  account: string | null,
  now = Date.now(),
): Promise<{ accounts: string[]; cuentas: SubscriptionAccount[] } | null> {
  const mine = (await accountsView(scope.entries)).cuentas.filter((c) => c.repos.some((r) => scope.repos.includes(r)));
  const shown = account ? mine.filter((c) => c.account === account) : mine;
  if (account && !shown.length) return null;

  const accounts = await Promise.all(
    shown.map(async (c) => ({
      ...computeSubscription({
        account: c.account,
        plan: c.plan,
        // Only the repos it sees: another workspace's are said by that workspace's name.
        repos: c.repos.filter((r) => scope.repos.includes(r)),
        history: await usageHistory(c.account),
        now,
      }),
      sharedWith: sharedWith(scope, c.repos),
    })),
  );

  return { accounts: mine.map((c) => c.account), cuentas: accounts };
}

function sharedWith(scope: SubscriptionScope, repos: string[]): SharedWith {
  const others = scope.workspaces.filter((w) => w.slug !== scope.workspace && w.repos.some((r) => repos.includes(r)));
  const names = others.flatMap((w) => scope.seen.find((s) => s.slug === w.slug)?.name ?? []);

  return { names, others: others.length - names.length };
}
