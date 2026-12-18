import type { RepoEntry } from '@platform/agents/repo-context.js';
import { usageHistory } from '@platform/claude/claude-usage.js';
import { computeSubscription, type Subscription } from './subscription.js';
import { accountsView } from '../workspaces/claude-accounts.js';

// GET /api/metrics/subscription[?account=<account>] (#234, admins only): each
// Claude account's use of its plan, computed by domains/metrics/subscription.ts
// from the quota's history.
// The accounts are those of Ajustes → Workspaces.

export async function subscriptionView(
  entries: RepoEntry[],
  account: string | null,
  now = Date.now(),
): Promise<{ accounts: string[]; cuentas: Subscription[] } | null> {
  const all = (await accountsView(entries)).cuentas;
  const shown = account ? all.filter((c) => c.account === account) : all;
  if (account && !shown.length) return null;

  const accounts = await Promise.all(
    shown.map(async (c) =>
      computeSubscription({
        account: c.account,
        plan: c.plan,
        repos: c.repos,
        history: await usageHistory(c.account),
        now,
      }),
    ),
  );

  return { accounts: all.map((c) => c.account), cuentas: accounts };
}
