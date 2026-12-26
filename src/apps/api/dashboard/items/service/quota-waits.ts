import { missingProgram } from '@platform/agents/program/programs.js';
import { repoAgentResource } from '@platform/agents/repo-agent.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Quota } from '@platform/quotas/quotas.js';
import type { RepoAgent } from '@domains/workspaces/repo-agents.js';
import type { IssueView } from '../types.js';

// Which agents wait for their quota, for the notice of each item (#508), and
// the ones a work can go on with meanwhile.

export interface QuotaWaitView {
  repo: string;
  // The agent's connection, when it isn't the repo's default one: only the
  // works that chose it wait.
  agent?: string;
  resetAt: string;
  window?: string;
  resetEstimated?: true;
  // Its login, lost (#921): and how it's renewed.
  login?: true;
  hint?: string;
  // The workspace's other agents that can run now.
  others: Array<{ id: string; name: string }>;
}

export function quotaWaitsOf(entry: RepoEntry, agents: RepoAgent[], quotas: Quota[]): QuotaWaitView[] {
  const out = (resource: string) => quotas.find((q) => q.resource === resource && q.state === 'exhausted');
  const free = agents.filter((a) => !out(a.resource) && !missingProgram(a.integration));

  const waitOf = (resource: string, agent?: string): QuotaWaitView[] => {
    const quota = out(resource);
    if (!quota?.resetAt) return [];

    return [
      {
        repo: entry.productRepo,
        ...(agent ? { agent } : {}),
        resetAt: quota.resetAt,
        ...(quota.window ? { window: String(quota.window) } : {}),
        ...(quota.resetEstimated ? { resetEstimated: true as const } : {}),
        ...(quota.reason === 'login' ? { login: true as const, hint: typeof quota.hint === 'string' ? quota.hint : '' } : {}),
        others: free.map(({ id, name }) => ({ id, name })),
      },
    ];
  };

  return [...waitOf(repoAgentResource(entry)), ...agents.filter((a) => !a.default).flatMap((a) => waitOf(a.resource, a.id))];
}

// The work behind an item, once delegated, with the agent chosen for it. One
// that's no longer the workspace's runs with the default (agent-entry.ts).
export function workAgentOf(work: IssueView | undefined, agents: RepoAgent[]): { agent?: string } | null {
  if (!work?.workId || work.undelegated) return null;

  const chosen = agents.find((a) => a.id === work.agent && !a.default);

  return chosen ? { agent: chosen.id } : {};
}
