import { getDb } from '@platform/db/db.js';
import { agentModelsOf, offeredModels } from '@platform/agents/agent-models.js';
import { agentAccountOf } from '@platform/config/repos-store.js';
import { DEFAULT_LEVEL, isLevel, type Level, type LevelModel } from '@platform/config/levels.js';
import { levelsOf } from './model-levels.js';

// What Delegar a ronin offers to run a work with (#1137): each agent of the
// repo's workspace, at each of ronin's levels (what each one is in its
// account), or one of the account's other models, outside the levels.
// Nothing chosen: the workspace's agent and level.

export interface RunAgentChoice {
  // Its connection: what's sent back as `agent`.
  id: string;
  integration: string;
  account: string;
  default: boolean;
  // What each level runs with in its account (Ultra unmapped, Avanzado's); null when it isn't mapped.
  levels: Record<Level, LevelModel | null>;
  // Its models outside the levels that are used (#1353), with their names.
  others: Array<{ value: string; name: string }>;
}

export interface RunChoices {
  level: Level;
  agents: RunAgentChoice[];
}

// Claude's names before its list is read.
const CLAUDE_NAMES = ['opus', 'sonnet', 'haiku'];

async function workspaceOfRepo(repo: string) {
  return getDb()
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select(['workspaces.id', 'workspaces.default_level', 'workspaces.default_agent_connection_id'])
    .where('projects.repo', '=', repo)
    .executeTakeFirst();
}

export async function runChoicesOf(repo: string): Promise<RunChoices> {
  const workspace = await workspaceOfRepo(repo);
  if (!workspace) return { level: DEFAULT_LEVEL, agents: [] };

  const connections = await getDb()
    .selectFrom('workspace_agents')
    .innerJoin('connections', 'connections.id', 'workspace_agents.connection_id')
    .select(['connections.id', 'connections.integration', 'connections.config'])
    .where('workspace_agents.workspace_id', '=', workspace.id)
    .where('connections.integration', 'in', ['claude', 'codex'])
    .where('connections.disabled_at', 'is', null)
    .orderBy('connections.id')
    .execute();
  const agents = await Promise.all(
    connections.map(async (c): Promise<RunAgentChoice> => {
      const account = agentAccountOf(c.integration, c.config);
      const [levels, list] = await Promise.all([levelsOf(c.integration, account), agentModelsOf(c.integration, account)]);
      const offered = offeredModels(list);
      const mapped = new Set(Object.values(levels).map((l) => l?.model));
      const models = offered.length
        ? offered.map((m) => ({ value: m.value, name: m.name }))
        : c.integration === 'claude'
          ? CLAUDE_NAMES.map((value) => ({ value, name: value }))
          : [];

      return {
        id: String(c.id),
        integration: c.integration,
        account,
        default: String(c.id) === String(workspace.default_agent_connection_id),
        levels: {
          fast: levels.fast ?? null,
          balanced: levels.balanced ?? null,
          advanced: levels.advanced ?? null,
          ultra: levels.ultra ?? levels.advanced ?? null,
        },
        others: models.filter((m) => !mapped.has(m.value)),
      };
    }),
  );

  return { level: isLevel(workspace.default_level) ? workspace.default_level : DEFAULT_LEVEL, agents };
}

// What was chosen, checked against what's offered; null when it isn't.
export async function checkRunChoice(
  repo: string,
  raw: { agent: string; level?: string; model?: string },
): Promise<{ agent: string; level?: Level; model?: string } | null> {
  const agent = (await runChoicesOf(repo)).agents.find((a) => a.id === raw.agent);
  if (!agent) return null;
  if (raw.model)
    return agent.others.some((m) => m.value === raw.model) || Object.values(agent.levels).some((l) => l?.model === raw.model)
      ? { agent: agent.id, model: raw.model }
      : null;

  return isLevel(raw.level) ? { agent: agent.id, level: raw.level } : null;
}
