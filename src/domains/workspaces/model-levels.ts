import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { notifyChange } from '@platform/events/changes.js';
import { TASK_TYPES } from '@platform/config/settings.js';
import { agentAccountOf } from '@platform/config/repos-store.js';
import { DEFAULT_LEVEL, isLevel, LEVEL_NAME, missingLevels, RONIN_TASK_LEVELS, type Level, type LevelMap } from '@platform/config/levels.js';
import { listWorkspaces } from './workspaces.js';
import { accountModelChoices } from './agent-models.js';
import { record, SettingsError } from './settings.js';
import { settleModelBlocks } from '@domains/model/quota-blocks.js';

// Ajustes → Agente y modelos of a workspace (#1137), admins only:
//   GET  /api/settings/workspaces/<slug>/models          its agents with their levels, its level and its exceptions
//   POST /api/settings/workspaces/<slug>/models          { level }: the level its tasks run with
//   POST /api/settings/workspaces/<slug>/models/task     { task, integration, level }: an exception; level null takes it away
//   POST /api/settings/models/<integration>/<account>/levels  { level, model, effort? }: a level of an agent account
//
// The levels are the account's: every workspace it works in runs them.
// The default agent is chosen as before (POST /workspaces/<slug>/agents).

const WHAT = 'Agente y modelos';

export interface LevelsAgentView {
  id: string;
  name: string;
  integration: string;
  account: string;
  default: boolean;
  levels: LevelMap;
  // The required levels it hasn't mapped: until it has, ronin doesn't take work with it.
  missing: Level[];
}

export interface TaskLevelView {
  task: string;
  integration: string;
  level: Level;
  // ronin's own, untouched by the workspace.
  ronin: boolean;
}

export interface ModelsPageView {
  slug: string;
  name: string;
  level: Level;
  agents: LevelsAgentView[];
  exceptions: TaskLevelView[];
  // The task types an exception can be given.
  tasks: string[];
}

async function workspaceOf(slug: string) {
  const w = (await listWorkspaces(getDb())).find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`No hay un workspace ${slug}.`, { status: 404 });

  return w;
}

export async function levelsOf(integration: string, account: string): Promise<LevelMap> {
  const rows = await getDb()
    .selectFrom('agent_levels')
    .select(['level', 'model', 'effort'])
    .where('integration', '=', integration)
    .where('account', '=', account)
    .execute();

  return Object.fromEntries(rows.filter((r) => isLevel(r.level)).map((r) => [r.level, { model: r.model, ...(r.effort ? { effort: r.effort } : {}) }]));
}

// What a workspace's exceptions are with each of its agents: its own, and
// ronin's that it didn't change or take away.
export function exceptionsOf(integrations: string[], own: Array<{ task_type: string; integration: string; level: string | null }>): TaskLevelView[] {
  const out: TaskLevelView[] = [];
  for (const integration of integrations) {
    const mine = own.filter((r) => r.integration === integration);
    // One of a task type that's gone (fix-e2e) isn't shown: nothing runs with it.
    for (const row of mine)
      if (isLevel(row.level) && TASK_TYPES.includes(row.task_type)) out.push({ task: row.task_type, integration, level: row.level, ronin: false });
    for (const [task, level] of Object.entries(RONIN_TASK_LEVELS))
      if (!mine.some((r) => r.task_type === task)) out.push({ task, integration, level, ronin: true });
  }

  return out;
}

export async function modelsPageView(slug: string): Promise<ModelsPageView> {
  const w = await workspaceOf(slug);
  const db = getDb();
  const [row, own, connections] = await Promise.all([
    db.selectFrom('workspaces').select(['id', 'default_level']).where('slug', '=', slug).executeTakeFirstOrThrow(),
    db
      .selectFrom('workspaces')
      .innerJoin('task_levels', 'task_levels.workspace_id', 'workspaces.id')
      .select(['task_type', 'integration', 'level'])
      .where('slug', '=', slug)
      .execute(),
    db.selectFrom('connections').select(['id', 'config']).where('integration', 'in', ['claude', 'codex']).execute(),
  ]);
  const agents = await Promise.all(
    w.agents
      .filter((a) => a.integration === 'claude' || a.integration === 'codex')
      .map(async (a): Promise<LevelsAgentView> => {
        const account = agentAccountOf(a.integration, connections.find((c) => c.id === a.id)?.config);
        const levels = await levelsOf(a.integration, account);

        return {
          id: a.id,
          name: a.name,
          integration: a.integration,
          account,
          default: a.default,
          levels,
          missing: missingLevels(levels),
        };
      }),
  );
  const integrations = [...new Set(agents.map((a) => a.integration))];

  return {
    slug: w.slug,
    name: w.name,
    level: isLevel(row.default_level) ? row.default_level : DEFAULT_LEVEL,
    agents,
    exceptions: exceptionsOf(integrations, own),
    tasks: TASK_TYPES,
  };
}

const levelIn = (value: unknown): Level => {
  if (!isLevel(value)) throw new SettingsError('Ese nivel no existe.');
  return value;
};

// The level a workspace's tasks run with.
export async function setWorkspaceLevel(login: string, slug: string, body: Record<string, unknown>): Promise<ModelsPageView> {
  const level = levelIn(body.level);
  const w = await workspaceOf(slug);
  const before = (await getDb().selectFrom('workspaces').select('default_level').where('slug', '=', slug).executeTakeFirstOrThrow()).default_level;
  if (before !== level) {
    await getDb().updateTable('workspaces').set({ default_level: level }).where('slug', '=', slug).execute();
    await record({ login, what: `${WHAT} · ${w.name} · nivel`, from: LEVEL_NAME[before as Level] ?? before, to: LEVEL_NAME[level] });
    notifyChange({ type: 'workspaces' });
  }

  return modelsPageView(slug);
}

// An exception: the level a task type runs with when an agent runs it. A
// null level takes it away; one that's ronin's stays taken away, and one
// set back to ronin's is ronin's again.
export async function setTaskLevel(login: string, slug: string, body: Record<string, unknown>): Promise<ModelsPageView> {
  const task = typeof body.task === 'string' ? body.task : '';
  if (!TASK_TYPES.includes(task)) throw new SettingsError('Ese tipo de tarea no existe.');
  const integration = body.integration === 'claude' || body.integration === 'codex' ? body.integration : null;
  if (!integration) throw new SettingsError('Ese agente no existe.');
  const level = body.level === null ? null : levelIn(body.level);
  const w = await workspaceOf(slug);
  const db = getDb();
  const id = (await db.selectFrom('workspaces').select('id').where('slug', '=', slug).executeTakeFirstOrThrow()).id;
  const where = { workspace_id: id, integration, task_type: task };
  const before = await db
    .selectFrom('task_levels')
    .select('level')
    .where('workspace_id', '=', id)
    .where('integration', '=', integration)
    .where('task_type', '=', task)
    .executeTakeFirst();
  const ronin = RONIN_TASK_LEVELS[task] ?? null;
  const was = before ? before.level : ronin;

  if (level === ronin)
    await db.deleteFrom('task_levels').where('workspace_id', '=', id).where('integration', '=', integration).where('task_type', '=', task).execute();
  else
    await db
      .insertInto('task_levels')
      .values({ ...where, level, updated_by: login })
      .onConflict((oc) =>
        oc.columns(['workspace_id', 'integration', 'task_type']).doUpdateSet({ level, updated_by: login, updated_at: new Date().toISOString() }),
      )
      .execute();

  if (was !== level) {
    const name = (l: string | null) => (l ? (LEVEL_NAME[l as Level] ?? l) : 'el del workspace');
    await record({ login, what: `${WHAT} · ${w.name} · ${task} con ${integration === 'codex' ? 'Codex' : 'Claude'}`, from: name(was), to: name(level) });
    notifyChange({ type: 'workspaces' });
  }

  return modelsPageView(slug);
}

// A level of an agent account: one of its models, with one of its efforts
// (none: the model's own).
export async function setAgentLevel(login: string, integration: string, account: string, body: Record<string, unknown>): Promise<{ levels: LevelMap }> {
  if (integration !== 'claude' && integration !== 'codex') throw new SettingsError('Ese agente no existe.');
  const level = levelIn(body.level);
  const choices = await accountModelChoices(integration, account);
  const model = typeof body.model === 'string' ? body.model : '';
  if (!choices.models.includes(model)) throw new SettingsError('Ese modelo no está entre los que se usan de la cuenta.');
  const effort = body.effort === null || body.effort === undefined || body.effort === '' ? null : String(body.effort);
  if (effort && !choices.efforts.includes(effort)) throw new SettingsError('Ese esfuerzo no existe.');

  const before = (await levelsOf(integration, account))[level];
  const values = { model, effort, updated_by: login, updated_at: new Date().toISOString() };
  await getDb()
    .insertInto('agent_levels')
    .values({ integration, account, level, ...values })
    .onConflict((oc) => oc.columns(['integration', 'account', 'level']).doUpdateSet(values))
    .execute();
  // What waited on a model of the account that's gone goes on now.
  await settleModelBlocks(getDb(), { source: 'dashboard' }, integration, account);
  const shown = (m?: { model: string; effort?: string | null }) => (m ? `${m.model}${m.effort ? ` · ${m.effort}` : ''}` : 'sin elegir');
  if (shown(before) !== shown({ model, effort })) {
    await record({ login, what: `${WHAT} · ${account} · ${LEVEL_NAME[level]}`, from: shown(before), to: shown({ model, effort }) });
    log.info(`niveles: ${login} puso ${LEVEL_NAME[level]} de ${integration}:${account} en ${shown({ model, effort })}`);
    notifyChange({ type: 'workspaces' });
  }

  return { levels: await levelsOf(integration, account) };
}
