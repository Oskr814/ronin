import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// The migration to ronin's levels (#1137): what each workspace had saved
// goes to its accounts' levels and its exceptions, and the workspaces start
// on Equilibrado.
describe.skipIf(!TEST_DATABASE_URL)('0106_model_levels', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it("keeps each account's models as its levels and a task type's own model as an exception", async () => {
    // Arrange
    const migration = await import('./migrations/0106_model_levels.js');
    await changingSchema(() => migration.down(db as never));
    const connection = async (integration: string, account: string) =>
      (
        await db
          .insertInto('connections')
          .values({ integration, name: `${integration} · ${account}`, roles: ['agent'], credential_kind: 'subscription', config: JSON.stringify({ account }) })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const claude = await connection('claude', 'equipo');
    const codex = await connection('codex', 'otro');
    const github = await connection('github', 'gh');
    const agent = { tiers: { fast: { model: 'sonnet', effort: 'medium' } }, model: 'opus', codex: { model: 'gpt-9-astra' } };
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({ slug: 'contoso', name: 'Contoso', code_connection_id: github, issues_scope: '{}', default_agent_connection_id: claude })
      .returning('id')
      .executeTakeFirstOrThrow();
    await sql`update workspaces set agent = ${JSON.stringify(agent)}::jsonb where id = ${workspace}`.execute(db);
    await db
      .insertInto('workspace_agents')
      .values([
        { workspace_id: workspace, connection_id: claude },
        { workspace_id: workspace, connection_id: codex },
      ])
      .execute();
    await db
      .insertInto('agent_models')
      .values({
        integration: 'codex',
        account: 'otro',
        models: JSON.stringify([
          { value: 'gpt-9-astra', default: true, efforts: [] },
          { value: 'gpt-9-mini', efforts: [] },
        ]),
        tried_at: new Date().toISOString(),
      })
      .execute();
    const config = { productRepo: 'contoso/contoso', productRepoPath: '/c', agent: { models: { 'review-pr': 'haiku' }, reviewWorkerModel: 'sonnet' } };
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace, repo: 'contoso/contoso', config: JSON.stringify(config) })
      .execute();
    await db.insertInto('task_settings').values({ task_type: 'plan', model: 'opus', updated_by: 'ana' }).execute();

    // Act
    await changingSchema(() => migration.up(db as never));

    // Assert
    const levels = await db
      .selectFrom('agent_levels')
      .select(['integration', 'account', 'level', 'model', 'effort'])
      .orderBy('integration')
      .orderBy('level')
      .execute();
    expect(levels).toEqual([
      { integration: 'claude', account: 'equipo', level: 'advanced', model: 'opus', effort: 'high' },
      { integration: 'claude', account: 'equipo', level: 'balanced', model: 'sonnet', effort: 'medium' },
      { integration: 'claude', account: 'equipo', level: 'fast', model: 'sonnet', effort: 'medium' },
      { integration: 'codex', account: 'otro', level: 'advanced', model: 'gpt-9-astra', effort: 'high' },
      { integration: 'codex', account: 'otro', level: 'balanced', model: 'gpt-9-mini', effort: 'medium' },
      { integration: 'codex', account: 'otro', level: 'fast', model: 'gpt-9-mini', effort: 'low' },
    ]);
    const tasks = await db.selectFrom('task_levels').select(['integration', 'task_type', 'level']).orderBy('integration').orderBy('task_type').execute();
    expect(tasks).toEqual([
      { integration: 'claude', task_type: 'plan', level: 'advanced' },
      { integration: 'claude', task_type: 'review-pr', level: 'fast' },
      { integration: 'codex', task_type: 'plan', level: 'advanced' },
      { integration: 'codex', task_type: 'review-pr', level: 'fast' },
    ]);
    const project = await db.selectFrom('projects').select('config').where('repo', '=', 'contoso/contoso').executeTakeFirstOrThrow();
    expect(project.config.agent).toEqual({ reviewWorkerModel: 'sonnet' });
    const row = await db.selectFrom('workspaces').select('default_level').where('id', '=', workspace).executeTakeFirstOrThrow();
    expect(row.default_level).toBe('balanced');
  });
});
