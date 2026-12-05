import type { RepoEntry } from '@platform/agents/repo-context.js';
import { usageHistory } from '@platform/claude/claude-usage.js';
import { teamDataOf } from './view.js';
import { computeSubscription, type Subscription } from './subscription.js';
import { accountsView } from '../workspaces/claude-accounts.js';
import { listRuns } from '@platform/agents/runs.js';

// GET /api/metrics/subscription[?account=<account>] (#234, admins only): each
// Claude account's use of its plan, computed by domains/metrics/subscription.ts
// from the quota's history, ronin's runs and what Métricas knows of the
// work (sync.ts).
// The accounts are those of Ajustes → Workspaces.

// Eight closed weeks plus the current one, and the runs of the issues and
// PRs that closed in the last 30 days.
const RUN_DAYS = 63;

export async function subscriptionView(
  entries: RepoEntry[],
  account: string | null,
  now = Date.now(),
): Promise<{ accounts: string[]; cuentas: Subscription[] } | null> {
  const all = (await accountsView(entries)).cuentas;
  const shown = account ? all.filter((c) => c.account === account) : all;
  if (account && !shown.length) return null;
  const runs = await listRuns(RUN_DAYS, new Date(now));
  const accounts = await Promise.all(
    shown.map(async (c) =>
      computeSubscription({
        account: c.account,
        plan: c.plan,
        repos: c.repos,
        history: await usageHistory(c.account),
        // A run on its repo's API key didn't use the plan: only the ones from
        // before the API fallback (#421) was removed (#508) say so.
        runs: runs.filter((r) => r.account === c.account && r.billing !== 'api'),
        teamData: await teamDataOf(c.repos, now),
        now,
      }),
    ),
  );
  return { accounts: all.map((c) => c.account), cuentas: accounts };
}
