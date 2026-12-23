import type { Db } from '../db/db.js';
import { accountName } from '../claude/claude-usage.js';
import { DEFAULT_LEVEL, isLevel, type Level, type LevelMap } from './levels.js';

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
    .select([
      'projects.repo',
      'projects.config',
      'workspaces.id as workspaceId',
      'workspaces.default_level as level',
      'connections.id as agentConnectionId',
      'connections.config as agentConfig',
      'connections.integration as agentIntegration',
    ])
    .where('projects.archived_at', 'is', null)
    .orderBy('projects.id')
    .execute();
  const [levels, tasks] = await Promise.all([
    db.selectFrom('agent_levels').select(['integration', 'account', 'level', 'model', 'effort']).execute(),
    db.selectFrom('task_levels').select(['workspace_id', 'integration', 'task_type', 'level']).execute(),
  ]);
  const entries = rows
    .filter((r) => typeof r.config?.productRepo === 'string')
    .map((r) => {
      const integration = r.agentIntegration ?? 'claude';
      // Without a default agent, the account its entry names (repo-agent.ts).
      const account = r.agentConfig ? agentAccountOf(integration, r.agentConfig) : agentAccountOf('claude', { claudeConfigDir: r.config?.claudeConfigDir });
      const models: ModelsOf = {
        level: isLevel(r.level) ? r.level : DEFAULT_LEVEL,
        levels: Object.fromEntries(
          levels
            .filter((l) => l.integration === integration && l.account === account && isLevel(l.level))
            .map((l) => [l.level, { model: l.model, ...(l.effort ? { effort: l.effort } : {}) }]),
        ),
        tasks: Object.fromEntries(
          tasks.filter((t) => t.workspace_id === r.workspaceId && t.integration === integration).map((t) => [t.task_type, isLevel(t.level) ? t.level : null]),
        ),
      };
      return withWorkspaceAgent(r.config, models, r.agentConfig, r.agentIntegration, r.agentConnectionId);
    });
  return entries.length ? entries : null;
}

// An agent connection's account: its name, or for a Claude one without it,
// its folder's (as repo-agent.ts's repoAccount names it).
export function agentAccountOf(integration: string, config: Record<string, unknown> | null | undefined): string {
  if (typeof config?.account === 'string' && config.account) return config.account;
  if (integration !== 'claude') return 'default';

  return accountName(typeof config?.claudeConfigDir === 'string' ? config.claudeConfigDir : '');
}

// What its workspace's agent runs it with (#1137): the workspace's level and
// exceptions with that agent, and the levels of its account.
export interface ModelsOf {
  level: Level;
  levels: LevelMap;
  tasks: Record<string, Level | null>;
}

export function withWorkspaceAgent(
  entry: Record<string, unknown>,
  models: ModelsOf | null | undefined,
  agentConfig: Record<string, unknown> | null | undefined,
  integration: string | null = 'claude',
  connectionId: string | null = null,
): Record<string, unknown> {
  const out = { ...entry };
  delete out.codex;
  delete out.claudeAccount;
  // Its connection (#1302): what a conversation's session and a run name it by.
  if (connectionId) out.agentConnectionId = String(connectionId);
  else delete out.agentConnectionId;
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
    // One without a folder of its own, a gateway's (#1302): its account by name.
    const account = agentConfig.account;
    if (!out.claudeConfigDir && typeof account === 'string' && account) out.claudeAccount = account;
    else delete out.claudeAccount;
  }
  // Of a repo's own `agent` block, only its reviewers' model is still read.
  const own = (entry.agent as Record<string, unknown> | undefined) ?? {};
  const merged = {
    ...(typeof own.reviewWorkerModel === 'string' ? { reviewWorkerModel: own.reviewWorkerModel } : {}),
    // What's left out is the default: Equilibrado, ronin's sizes, no exceptions.
    ...(models && models.level !== DEFAULT_LEVEL ? { level: models.level } : {}),
    ...(models && Object.keys(models.levels).length ? { levels: models.levels } : {}),
    ...(models && Object.keys(models.tasks).length ? { tasks: models.tasks } : {}),
  };
  if (Object.keys(merged).length) out.agent = merged;
  else delete out.agent;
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
