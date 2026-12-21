import { getDb, type Db } from '../db/db.js';
import { isLevel, type Level } from '../config/levels.js';
import { agentAccountOf, withWorkspaceAgent } from '../config/repos-store.js';
import { log } from '../logger.js';
import { currentRepo, type RepoEntry } from './repo-context.js';
import type { AgentTask } from './agent-task-types.js';

// The agent and model a work runs with when someone chose them as they
// delegated it (#1137): the work's agent connection
// (works.agent_connection_id) and, in its options, `run`: a level of that
// agent's account or a model outside its levels. Every task of the work
// runs with them (its plan, its parts, their retries and reviews); what
// isn't chosen is the workspace's, as before.

export interface WorkRun {
  level?: Level;
  model?: string;
}

export function workRunOf(options: unknown): WorkRun | null {
  const run = (options as { run?: unknown } | null)?.run;
  if (!run || typeof run !== 'object') return null;

  const { level, model } = run as { level?: unknown; model?: unknown };
  if (typeof model === 'string' && model) return { model };
  if (isLevel(level)) return { level };

  return null;
}

type Of = Pick<AgentTask, 'workId' | 'workKey' | 'issueNumber'>;

// The work a task is of, by its id, or by its key in the active repo's workspace.
async function workOf(db: Db, repo: string, task: Of) {
  const key = task.workKey ?? (task.issueNumber !== undefined ? `${repo}#${task.issueNumber}` : null);
  if (!task.workId && !key) return null;

  let query = db
    .selectFrom('works')
    .innerJoin('projects', 'projects.workspace_id', 'works.workspace_id')
    .select(['works.workspace_id as workspaceId', 'works.agent_connection_id as connectionId', 'works.options'])
    .where('projects.repo', '=', repo);
  // Its key, or its tracker's id (a GitHub issue's is its key: owner/repo#12).
  query = task.workId
    ? query.where('works.id', '=', task.workId)
    : query.where((eb) =>
        eb.or([
          eb('works.key', '=', key),
          eb(
            'works.id',
            'in',
            eb.selectFrom('external_refs').select('entity_id').where('entity_type', '=', 'work').where('kind', '=', 'work').where('external_id', '=', key!),
          ),
        ]),
      );

  return (await query.executeTakeFirst()) ?? null;
}

// The active repo's entry as the work runs it, or null when nobody chose
// for it (or there's no database, or no work).
export async function workRunEntry(task: Of): Promise<RepoEntry | null> {
  const entry = currentRepo();
  if (!entry || (!task.workId && !task.workKey && task.issueNumber === undefined)) return null;

  let db: Db;
  try {
    db = getDb();
  } catch {
    return null;
  }

  const work = await workOf(db, entry.productRepo, task).catch((error: unknown) => {
    log.error(`${entry.productRepo}: no se pudo leer con qué modelo corre el trabajo`, error);
    return null;
  });
  const run = workRunOf(work?.options);
  if (!work || (!work.connectionId && !run)) return null;

  return entryForRun(db, entry, work.workspaceId, work.connectionId, run);
}

// The entry with the chosen agent's account, its levels and the
// workspace's exceptions with it; at the chosen level, or with the chosen model.
export async function entryForRun(db: Db, entry: RepoEntry, workspaceId: string, connectionId: string | null, run: WorkRun | null): Promise<RepoEntry> {
  const [workspace, connection] = await Promise.all([
    db
      .selectFrom('workspaces')
      .leftJoin('connections', 'connections.id', 'workspaces.default_agent_connection_id')
      .select(['workspaces.default_level as level', 'connections.integration', 'connections.config'])
      .where('workspaces.id', '=', workspaceId)
      .executeTakeFirst(),
    connectionId
      ? db
          .selectFrom('connections')
          .select(['integration', 'config'])
          .where('id', '=', connectionId)
          .where('integration', 'in', ['claude', 'codex'])
          .executeTakeFirst()
      : null,
  ]);
  // A connection that's gone: the workspace's agent.
  const agent = connection ?? (workspace?.integration ? { integration: workspace.integration, config: workspace.config } : null);
  const integration = agent?.integration ?? 'claude';
  const account = agent ? agentAccountOf(integration, agent.config) : agentAccountOf('claude', { claudeConfigDir: entry.claudeConfigDir });
  const [levels, tasks] = await Promise.all([
    db.selectFrom('agent_levels').select(['level', 'model', 'effort']).where('integration', '=', integration).where('account', '=', account).execute(),
    db.selectFrom('task_levels').select(['task_type', 'level']).where('workspace_id', '=', workspaceId).where('integration', '=', integration).execute(),
  ]);
  const level = run?.level ?? (isLevel(workspace?.level) ? workspace.level : 'balanced');
  const models = {
    // The chosen level goes for the work as the workspace's does: its exceptions still hold.
    level,
    levels: Object.fromEntries(levels.filter((l) => isLevel(l.level)).map((l) => [l.level, { model: l.model, ...(l.effort ? { effort: l.effort } : {}) }])),
    tasks: Object.fromEntries(tasks.map((t) => [t.task_type, isLevel(t.level) ? t.level : null])),
  };
  const out = withWorkspaceAgent(entry as unknown as Record<string, unknown>, models, agent?.config ?? null, integration) as unknown as RepoEntry;
  // Chosen, the level stays even when it's the default one; and a model outside the levels goes over them.
  if (run) out.agent = { ...out.agent, level, ...(run.model ? { model: run.model } : {}) };

  return out;
}
