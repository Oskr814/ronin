import { getDb } from '@platform/db/db.js';
import { agentName, agentQuotaKey } from '@platform/agents/agent-names.js';
import { agentAccountOf } from '@platform/config/repos-store.js';

// The agents each repo's workspace has (#1302), to say which of them a work
// can go on with when its own is out of quota.

export interface RepoAgent {
  // Its connection.
  id: string;
  integration: string;
  // As people read it: its account too when the workspace has several of its kind.
  name: string;
  default: boolean;
  // Its quota in the registry (platform/quotas/quotas.ts).
  resource: string;
}

export async function agentsOfRepos(repos: string[]): Promise<Map<string, RepoAgent[]>> {
  if (!repos.length) return new Map();

  const rows = await getDb()
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('workspace_agents', 'workspace_agents.workspace_id', 'workspaces.id')
    .innerJoin('connections', 'connections.id', 'workspace_agents.connection_id')
    .select(['projects.repo', 'workspaces.default_agent_connection_id as byDefault'])
    .select(['connections.id', 'connections.integration', 'connections.config'])
    .where('projects.repo', 'in', repos)
    .where('connections.integration', 'in', ['claude', 'codex'])
    .where('connections.disabled_at', 'is', null)
    .orderBy('connections.id')
    .execute();

  const agents = new Map<string, RepoAgent[]>();
  for (const row of rows) {
    const account = agentAccountOf(row.integration, row.config);
    const several = rows.filter((r) => r.repo === row.repo && r.integration === row.integration).length > 1;
    const agent = {
      id: String(row.id),
      integration: row.integration,
      name: several ? `${agentName(row.integration)} · ${account}` : agentName(row.integration),
      default: String(row.id) === String(row.byDefault),
      resource: agentQuotaKey(row.integration, account),
    };
    agents.set(row.repo, [...(agents.get(row.repo) ?? []), agent]);
  }

  return agents;
}
