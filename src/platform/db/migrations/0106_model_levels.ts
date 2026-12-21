import { sql, type Kysely } from 'kysely';

// ronin's levels (#1137). Each agent account maps them to a model and an
// effort (`agent_levels`); a workspace runs its tasks with its default level
// (`workspaces.default_level`), except those it gives another one with an
// agent (`task_levels`; a null level takes ronin's own away).
//
// What was saved before goes over, so each account keeps its models: a
// workspace's fast level becomes Rápido, its normal one Equilibrado and its
// deep one Avanzado, and an account in more than one workspace takes the
// first's. What wasn't chosen gets the level's size: Rápido and Equilibrado
// the agent's medium model (Equilibrado with medium effort), Avanzado its
// large one with high effort. A
// task type's own model (Ajustes → Claude, Avanzado, and a repo's `agent`
// block) becomes an exception with the level its model is closest to. The
// workspaces start on Equilibrado (decided in #1137): the tasks that ran on
// the deep level by default now run on it.

type Choice = { model?: string; effort?: string };
type Levels = Choice & { tiers?: { fast?: Choice; normal?: Choice } };

// What ronin ran each one with when nothing was chosen.
const RAN_WITH = { fast: { model: 'medium', effort: 'low' }, balanced: { model: 'medium', effort: 'medium' }, advanced: { model: 'large', effort: 'high' } };
const CLAUDE_SIZES: Record<string, string> = { large: 'opus', medium: 'sonnet', small: 'haiku' };
const MINI = /(^|[-_ .])mini($|[-_ .])/i;

const clean = (c: Choice | undefined): Choice => ({
  ...(c?.model ? { model: c.model } : {}),
  ...(c?.effort ? { effort: c.effort } : {}),
});

// A size of ronin's, in the account's names: Claude's aliases; Codex's
// default model and its small one, from its list.
function named(integration: string, model: string, list: Array<{ value: string; default?: boolean }>, own: Record<string, string>): string {
  if (integration === 'claude') return CLAUDE_SIZES[model] ?? model;
  if (own[model]) return own[model];
  if (model === 'large') return list.find((m) => m.default)?.value ?? model;
  if (model === 'medium' || model === 'small') return list.find((m) => MINI.test(m.value))?.value ?? model;

  return model;
}

// The level a task type's own model is closest to.
function levelOfModel(model: string, mapped: Record<string, Choice>): string {
  for (const level of ['advanced', 'balanced', 'fast']) if (mapped[level]?.model === model) return level;
  if (/haiku|small|mini/i.test(model)) return 'fast';
  if (/sonnet|medium/i.test(model)) return 'balanced';

  return 'advanced';
}

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('agent_levels')
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('account', 'text', (c) => c.notNull())
    .addColumn('level', 'text', (c) => c.notNull().check(sql`level in ('fast', 'balanced', 'advanced', 'ultra')`))
    .addColumn('model', 'text', (c) => c.notNull())
    .addColumn('effort', 'text')
    .addColumn('updated_by', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('agent_levels_pk', ['integration', 'account', 'level'])
    .execute();
  await sql`alter table workspaces add column default_level text not null default 'balanced' check (default_level in ('fast', 'balanced', 'advanced', 'ultra'))`.execute(
    db,
  );
  await db.schema
    .createTable('task_levels')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('task_type', 'text', (c) => c.notNull())
    .addColumn('level', 'text', (c) => c.check(sql`level in ('fast', 'balanced', 'advanced', 'ultra')`))
    .addColumn('updated_by', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('task_levels_pk', ['workspace_id', 'integration', 'task_type'])
    .execute();

  // Its `agent` as a key of the row: a test that rebuilds the schema may not have that column.
  const workspaces = (
    await sql<{ id: string; agent: (Levels & { codex?: Levels }) | null }>`select id, to_jsonb(w)->'agent' as agent from workspaces w order by id`.execute(db)
  ).rows;
  const agents = (
    await sql<{ workspace_id: string | null; integration: string; account: string; models: Record<string, string> | null }>`
    select wa.workspace_id, c.integration, coalesce(c.config->>'account', 'default') as account, c.config->'models' as models
    from connections c left join workspace_agents wa on wa.connection_id = c.id
    where c.integration in ('claude', 'codex') and c.disabled_at is null
    order by wa.workspace_id nulls last, c.id`.execute(db)
  ).rows;
  const lists = (await db.selectFrom('agent_models').select(['integration', 'account', 'models']).execute()) as Array<{
    integration: string;
    account: string;
    models: Array<{ value: string; default?: boolean }>;
  }>;
  const projects = (await db.selectFrom('projects').select(['id', 'workspace_id', 'config']).execute()) as Array<{
    id: string;
    workspace_id: string;
    config: Record<string, any>;
  }>;
  const overrides = (await db.selectFrom('task_settings').select(['task_type', 'model']).where('model', 'is not', null).execute()) as Array<{
    task_type: string;
    model: string;
  }>;

  // Each account's levels: from the first workspace it's in, or ronin's.
  const mapped = new Map<string, Record<string, Choice>>();
  for (const agent of agents) {
    const key = `${agent.integration}\0${agent.account}`;
    if (mapped.has(key)) continue;

    const workspace = workspaces.find((w) => w.id === agent.workspace_id);
    const stored: Levels | undefined = (agent.integration === 'codex' ? workspace?.agent?.codex : workspace?.agent) ?? undefined;
    const repo = projects.find((p) => p.workspace_id === agent.workspace_id && p.config?.agent)?.config.agent as Levels | undefined;
    const chosen = {
      fast: { ...clean(repo?.tiers?.fast), ...clean(stored?.tiers?.fast) },
      balanced: { ...clean(repo?.tiers?.normal), ...clean(stored?.tiers?.normal) },
      advanced: { ...clean(repo), ...clean(stored) },
    };
    const list = lists.find((l) => l.integration === agent.integration && l.account === agent.account)?.models ?? [];
    const levels: Record<string, Choice> = {};
    for (const level of ['fast', 'balanced', 'advanced'] as const) {
      const model = named(agent.integration, chosen[level].model ?? RAN_WITH[level].model, list, agent.models ?? {});
      levels[level] = { model, effort: chosen[level].effort ?? RAN_WITH[level].effort };
    }
    mapped.set(key, levels);
    for (const [level, choice] of Object.entries(levels))
      await db
        .insertInto('agent_levels')
        .values({ integration: agent.integration, account: agent.account, level, model: choice.model, effort: choice.effort ?? null, updated_by: 'ronin' })
        .execute();
  }

  // The task types' own models, as exceptions of each workspace with each of its agents.
  for (const workspace of workspaces) {
    const own = new Map<string, string>(overrides.map((o) => [o.task_type, o.model]));
    for (const project of projects.filter((p) => p.workspace_id === workspace.id))
      for (const [task, model] of Object.entries((project.config?.agent?.models ?? {}) as Record<string, string>)) if (model) own.set(task, model);
    if (!own.size) continue;

    for (const agent of agents.filter((a) => a.workspace_id === workspace.id)) {
      const levels = mapped.get(`${agent.integration}\0${agent.account}`) ?? {};
      for (const [task, model] of own)
        await db
          .insertInto('task_levels')
          .values({ workspace_id: workspace.id, integration: agent.integration, task_type: task, level: levelOfModel(model, levels), updated_by: 'ronin' })
          .onConflict((oc) => oc.doNothing())
          .execute();
    }
  }

  // A repo's `agent` block keeps only what's still read: its reviewers' model.
  for (const project of projects) {
    const agent = project.config?.agent as Record<string, unknown> | undefined;
    if (!agent) continue;

    const config = { ...project.config };
    if (typeof agent.reviewWorkerModel === 'string') config.agent = { reviewWorkerModel: agent.reviewWorkerModel };
    else delete config.agent;
    await db
      .updateTable('projects')
      .set({ config: JSON.stringify(config) })
      .where('id', '=', project.id)
      .execute();
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('task_levels').execute();
  await sql`alter table workspaces drop column default_level`.execute(db);
  await db.schema.dropTable('agent_levels').execute();
}
