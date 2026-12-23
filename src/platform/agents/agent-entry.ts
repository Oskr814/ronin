import type { Db } from '../db/db.js';
import { isLevel, type Level } from '../config/levels.js';
import { agentAccountOf, withWorkspaceAgent } from '../config/repos-store.js';
import type { RepoEntry } from './repo-context.js';

// A repo's entry with another of its workspace's agent connections (#1302):
// the account, the levels of that account and the workspace's exceptions
// with that agent, as if it were the workspace's default one. A work
// delegated with its own agent (#1137) and a conversation that chose one
// run inside it (withActiveRepo), and everything that asks the active repo
// for its agent gets that one.

// What was chosen beside the connection: a level of its account, or a model
// outside its levels.
export interface AgentRunChoice {
  level?: Level;
  model?: string;
}

// At the chosen level, or with the chosen model. A connection that's gone,
// or none: the workspace's default agent.
export async function entryWithAgent(
  db: Db,
  entry: RepoEntry,
  workspaceId: string,
  connectionId: string | null,
  run: AgentRunChoice | null = null,
): Promise<RepoEntry> {
  const [workspace, connection] = await Promise.all([
    db
      .selectFrom('workspaces')
      .leftJoin('connections', 'connections.id', 'workspaces.default_agent_connection_id')
      .select(['workspaces.default_level as level', 'connections.id', 'connections.integration', 'connections.config'])
      .where('workspaces.id', '=', workspaceId)
      .executeTakeFirst(),
    connectionId
      ? db
          .selectFrom('connections')
          // Still one of the workspace's (#1302): one taken out of it runs as its default.
          .innerJoin('workspace_agents', 'workspace_agents.connection_id', 'connections.id')
          .select(['connections.id', 'connections.integration', 'connections.config'])
          .where('connections.id', '=', connectionId)
          .where('workspace_agents.workspace_id', '=', workspaceId)
          .where('connections.integration', 'in', ['claude', 'codex'])
          .where('connections.disabled_at', 'is', null)
          .executeTakeFirst()
      : null,
  ]);
  const agent = connection ?? (workspace?.integration ? { id: workspace.id, integration: workspace.integration, config: workspace.config } : null);
  const integration = agent?.integration ?? 'claude';
  const account = agent ? agentAccountOf(integration, agent.config) : agentAccountOf('claude', { claudeConfigDir: entry.claudeConfigDir });
  const [levels, tasks] = await Promise.all([
    db.selectFrom('agent_levels').select(['level', 'model', 'effort']).where('integration', '=', integration).where('account', '=', account).execute(),
    db.selectFrom('task_levels').select(['task_type', 'level']).where('workspace_id', '=', workspaceId).where('integration', '=', integration).execute(),
  ]);
  const level = run?.level ?? (isLevel(workspace?.level) ? workspace.level : 'balanced');
  const models = {
    // The chosen level goes as the workspace's does: its exceptions still hold.
    level,
    levels: Object.fromEntries(levels.filter((l) => isLevel(l.level)).map((l) => [l.level, { model: l.model, ...(l.effort ? { effort: l.effort } : {}) }])),
    tasks: Object.fromEntries(tasks.map((t) => [t.task_type, isLevel(t.level) ? t.level : null])),
  };
  const out = withWorkspaceAgent(
    entry as unknown as Record<string, unknown>,
    models,
    agent?.config ?? null,
    integration,
    agent?.id ? String(agent.id) : null,
  ) as unknown as RepoEntry;
  // Chosen, the level stays even when it's the default one; and a model outside the levels goes over them.
  if (run) out.agent = { ...out.agent, level, ...(run.model ? { model: run.model } : {}) };

  return out;
}

// The entry with one connection of the repo's workspace; the entry as it is
// when the repo has no workspace in the database.
export async function entryWithConnection(db: Db, entry: RepoEntry, connectionId: string | null, run: AgentRunChoice | null = null): Promise<RepoEntry> {
  const project = await db.selectFrom('projects').select('workspace_id').where('repo', '=', entry.productRepo).executeTakeFirst();
  if (!project) return entry;

  return entryWithAgent(db, entry, String(project.workspace_id), connectionId, run);
}
