import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { agentEffortFor, agentModelFor } from '../config/config.js';
import { repoAccount } from './repo-agent.js';
import { withActiveRepo } from './repo-context.js';
import { workRunEntry } from './work-run.js';

// A work delegated with its own agent and level, or model (#1137): its
// runs go with them, with the workspace's exceptions for that agent.
// Invented data: Tienda runs on Claude and has a Codex account «equipo».
describe.skipIf(!TEST_DATABASE_URL)('the agent and model a work runs with', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let codex: string;
  let work: string;
  const REPO = 'acme/tienda';
  const entry = { productRepo: REPO, productRepoPath: `/repos/${REPO}/repo`, claudeConfigDir: '/claude/acme' };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    for (const table of ['task_levels', 'agent_levels', 'external_refs', 'works', 'projects', 'workspace_agents', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    const connection = (integration: string, config: Record<string, unknown>) =>
      db
        .insertInto('connections')
        .values({ integration, name: integration, roles: ['agent'], actor_profile: 'service_account', config: JSON.stringify(config) })
        .returning('id')
        .executeTakeFirstOrThrow();
    const claude = (await connection('claude', { claudeConfigDir: '/claude/acme' })).id;
    codex = (await connection('codex', { account: 'equipo', codexHome: '/codex/equipo' })).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', default_agent_connection_id: claude })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('workspace_agents')
      .values([
        { workspace_id: workspace, connection_id: claude },
        { workspace_id: workspace, connection_id: codex },
      ])
      .execute();
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    await db
      .insertInto('agent_levels')
      .values([
        { integration: 'codex', account: 'equipo', level: 'fast', model: 'gpt-9-luna-mini', effort: 'low', updated_by: 'ana' },
        { integration: 'codex', account: 'equipo', level: 'advanced', model: 'gpt-9-luna', effort: 'high', updated_by: 'ana' },
      ])
      .execute();
    await db
      .insertInto('task_levels')
      .values({ workspace_id: workspace, integration: 'codex', task_type: 'commit-message', level: 'fast', updated_by: 'ana' })
      .execute();
    work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'El total', origin: 'assigned', state: 'ready', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: claude, kind: 'work', external_id: `${REPO}#12` })
      .execute();
  });

  const chosen = (run: Record<string, unknown> | null, agent: string | null) =>
    db
      .updateTable('works')
      .set({ options: JSON.stringify(run ? { run } : {}), agent_connection_id: agent })
      .where('id', '=', work)
      .execute();
  // What a task of the work runs with, as runAgentTask sets it.
  const runs = (task: string) =>
    withActiveRepo(entry, async () => {
      const chosenEntry = await workRunEntry({ issueNumber: 12 });
      const read = () => ({ account: repoAccount().account, model: agentModelFor(task), effort: agentEffortFor(task) });

      return chosenEntry ? withActiveRepo(chosenEntry, async () => read()) : null;
    });

  it("runs at the level chosen with the agent chosen, and that agent's exceptions still hold", async () => {
    // Arrange
    await chosen({ level: 'advanced' }, codex);

    // Act
    const [plan, commit] = [await runs('plan'), await runs('commit-message')];

    // Assert
    expect(plan).toEqual({ account: 'equipo', model: 'gpt-9-luna', effort: 'high' });
    expect(commit).toEqual({ account: 'equipo', model: 'gpt-9-luna-mini', effort: 'low' });
  });

  it("runs every task with a model outside the levels, at the model's own effort", async () => {
    // Arrange
    await chosen({ model: 'gpt-8-sol' }, codex);

    // Act
    const [plan, commit] = [await runs('plan'), await runs('commit-message')];

    // Assert
    expect(plan).toEqual({ account: 'equipo', model: 'gpt-8-sol', effort: '' });
    expect(commit).toEqual(plan);
  });

  it("is the workspace's when nobody chose", async () => {
    // Arrange
    await chosen(null, null);

    // Act
    const run = await runs('plan');

    // Assert
    expect(run).toBeNull();
  });
});
