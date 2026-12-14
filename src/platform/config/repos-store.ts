import { sql } from 'kysely';
import type { Db } from '../db/db.js';
import { linearKeyEnv } from '../linear/key-env.js';

// The repos in the database (#662). Each repo's entry is its project's
// `config`: that's where loadRepos reads them and where Ajustes writes
// them. A repo comes in from Ajustes → Workspaces (domains/workspaces/workspaces.ts's
// addRepo); repos.json isn't read anymore.

// The entries, in the order they were added; null while the base has none.
// Each entry runs on its workspace's agent (#713): the account of its
// default agent (Claude's or Codex's, #921), and its model and effort, over
// what the entry says.
export async function reposInDb(db: Db): Promise<Array<Record<string, unknown>> | null> {
  const rows = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .leftJoin('connections', 'connections.id', 'workspaces.default_agent_connection_id')
    .leftJoin('connections as linear', (join) => join.on(sql`linear.id::text`, '=', sql`workspaces.issues_scope->'linear'->>'connectionId'`))
    .select([
      'projects.repo',
      'projects.config',
      'workspaces.agent',
      'connections.config as agentConfig',
      'connections.integration as agentIntegration',
      'linear.id as linearId',
      'linear.config as linearConfig',
    ])
    .where('projects.archived_at', 'is', null)
    .orderBy('projects.id')
    .execute();
  const entries = rows
    .filter((r) => typeof r.config?.productRepo === 'string')
    .map((r) => withWorkspaceLinear(withWorkspaceAgent(r.config, r.agent, r.agentConfig, r.agentIntegration), r.linearId, r.linearConfig));
  return entries.length ? entries : null;
}

// Its workspace's Linear (#713): the key of the connection the workspace
// chose its team with, over the one the entry named. Its projects by app
// (`explorationProject`) stay the entry's.
export function withWorkspaceLinear(
  entry: Record<string, unknown>,
  id: string | null | undefined,
  connectionConfig: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!id) return entry;
  const own = (entry.linear as Record<string, unknown> | undefined) ?? {};
  return { ...entry, linear: { ...own, apiKeyEnv: linearKeyEnv(id, connectionConfig) } };
}

type Levels = { model?: string; effort?: string; tiers?: Record<string, { model?: string; effort?: string }> };

export function withWorkspaceAgent(
  entry: Record<string, unknown>,
  stored: (Levels & { codex?: Levels }) | null | undefined,
  agentConfig: Record<string, unknown> | null | undefined,
  integration: string | null = 'claude',
): Record<string, unknown> {
  // The levels of the agent that runs it (#1019): Codex's are its own, in its models.
  const agent = integration === 'codex' ? stored?.codex : stored;
  const out = { ...entry };
  delete out.codex;
  // A Codex account: its name and its CODEX_HOME.
  if (agentConfig && integration === 'codex') {
    const account = typeof agentConfig.account === 'string' ? agentConfig.account : 'default';
    const home = typeof agentConfig.codexHome === 'string' ? agentConfig.codexHome : '';
    out.codex = { account, home };
    delete out.claudeConfigDir;
  }
  // Its account's folder; the default account's is none (config.claudeConfigDir).
  else if (agentConfig) {
    const dir = agentConfig.claudeConfigDir;
    if (typeof dir === 'string' && dir) out.claudeConfigDir = dir;
    else delete out.claudeConfigDir;
  }
  const own = (entry.agent as Record<string, unknown> | undefined) ?? {};
  const merged = {
    ...own,
    ...(agent?.model ? { model: agent.model } : {}),
    ...(agent?.effort ? { effort: agent.effort } : {}),
    ...(agent?.tiers && Object.keys(agent.tiers).length ? { tiers: agent.tiers } : {}),
  };
  if (Object.keys(merged).length) out.agent = merged;
  return out;
}

// One repo's entry, written whole (Ajustes, domains/workspaces/repos.ts).
export async function saveRepoConfig(db: Db, repo: string, config: Record<string, unknown>): Promise<void> {
  const done = await db
    .updateTable('projects')
    .set({ config: JSON.stringify(config) })
    .where('repo', '=', repo)
    .executeTakeFirst();
  if (!done.numUpdatedRows) throw new Error(`${repo} no está en la base`);
}
