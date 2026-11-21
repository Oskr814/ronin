import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0039_member_workspaces.ts (#713): a member's role by workspace.
// Where they had the same set and deploy in every repo of a workspace, it
// becomes their role there; anything else stays repo by repo. Invented people.
describe.skipIf(!TEST_DATABASE_URL)("a member's role by workspace", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('turns the same set in every repo of a workspace into its role, and keeps the rest as the repos’ own', async () => {
    const migration = await import('./migrations/0039_member_workspaces.js');
    await changingSchema(() => migration.down(db as never));
    const workspace = async (slug: string) =>
      (await db.insertInto('workspaces').values({ slug, name: slug, issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const [north, contoso] = [await workspace('northwind'), await workspace('contoso')];
    for (const [workspace_id, repo, archived] of [
      [north, 'northwind/tienda', false],
      [north, 'northwind/web', false],
      [north, 'northwind/vieja', true],
      [contoso, 'contoso/contoso', false],
      [contoso, 'contoso/api', false],
    ] as const)
      await db
        .insertInto('projects')
        .values({ workspace_id, repo, config: '{}', archived_at: archived ? new Date().toISOString() : null })
        .execute();
    const member = async (login: string, repos: Record<string, unknown>) => {
      const { id } = await db.insertInto('users').values({ name: login }).returning('id').executeTakeFirstOrThrow();
      await sql`insert into team_members (user_id, login, repos) values (${id}, ${login}, ${JSON.stringify(repos)}::jsonb)`.execute(db);
    };
    await member('ana-dev', {
      'northwind/tienda': { set: 'reuniones', desplegar: true },
      'northwind/web': { set: 'reuniones', desplegar: true },
      'contoso/contoso': { set: 'lectura' },
      'contoso/api': { set: 'todo' },
    });
    await member('beto-qa', { 'contoso/contoso': { hidden: true }, 'contoso/api': { hidden: true }, 'northwind/web': { custom: { notas: true } } });
    await member('carla-pm', {});

    await changingSchema(() => migration.up(db as never));
    const rows = await sql<{ login: string; workspaces: unknown; repos: unknown }>`select login, workspaces, repos from team_members order by login`.execute(
      db,
    );

    expect(rows.rows).toEqual([
      {
        login: 'ana-dev',
        workspaces: { northwind: { role: 'reuniones', desplegar: true } },
        repos: { 'contoso/contoso': { set: 'lectura' }, 'contoso/api': { set: 'todo' } },
      },
      { login: 'beto-qa', workspaces: { contoso: { role: 'ninguno' } }, repos: { 'northwind/web': { custom: { notas: true } } } },
      { login: 'carla-pm', workspaces: {}, repos: {} },
    ]);
  });
});
