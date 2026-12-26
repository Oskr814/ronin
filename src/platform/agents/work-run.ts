import { getDb, type Db } from '../db/db.js';
import { isLevel, type Level } from '../config/levels.js';
import { log } from '../logger.js';
import { entryWithAgent } from './agent-entry.js';
import { currentRepo, withActiveRepo, type RepoEntry } from './repo-context.js';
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

  return entryWithAgent(db, entry, work.workspaceId, work.connectionId, run);
}

// Runs `fn` with the agent the work runs with: what asks for its quota gets
// that account's, not the repo's.
export async function withWorkAgent<T>(work: Of, fn: () => Promise<T>): Promise<T> {
  const chosen = await workRunEntry(work);

  return chosen ? withActiveRepo(chosen, fn) : fn();
}
