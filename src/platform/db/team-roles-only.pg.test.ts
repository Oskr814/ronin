import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0056_team_roles_only.ts (#834): what people.json kept becomes
// roles, and the installation's settings that no longer exist go. Invented people.
describe.skipIf(!TEST_DATABASE_URL)('the team with roles only', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it("turns a repo's set, hidden and Personalizado into its role, and the default set into each workspace's default", async () => {
    const migration = await import('./migrations/0056_team_roles_only.js');
    const { id } = await db.insertInto('users').values({ name: 'Ana', login: 'ana' }).returning('id').executeTakeFirstOrThrow();
    const repos = {
      'acme/a': { set: 'reuniones', desplegar: true },
      'acme/b': { hidden: true },
      'acme/c': { custom: { notas: true, aprobar: false, acciones: false } },
      'acme/d': { role: 'todo' },
      'acme/e': { desplegar: false },
    };
    await db
      .insertInto('team_members')
      .values({ user_id: id, login: 'ana', repos: JSON.stringify(repos) })
      .execute();
    for (const slug of ['northwind', 'contoso'])
      await db
        .insertInto('workspaces')
        .values({ slug, name: slug, issues_scope: JSON.stringify({}) })
        .execute();
    await db
      .insertInto('team_settings')
      .values([
        { key: 'entrada', value: JSON.stringify('lista') },
        { key: 'porDefecto', value: JSON.stringify('lectura') },
        { key: 'workspaceDefaults', value: JSON.stringify({ contoso: 'ninguno' }) },
      ])
      .execute();

    await migration.up(db as never);

    const member = await db.selectFrom('team_members').select('repos').where('login', '=', 'ana').executeTakeFirstOrThrow();
    const settings = await db.selectFrom('team_settings').select(['key', 'value']).execute();
    expect(member.repos).toEqual({
      'acme/a': { role: 'reuniones', desplegar: true },
      'acme/b': { role: 'ninguno' },
      'acme/c': { role: 'reuniones' },
      'acme/d': { role: 'todo' },
      'acme/e': { desplegar: false },
    });
    expect(settings).toEqual([{ key: 'workspaceDefaults', value: { contoso: 'ninguno', northwind: 'lectura' } }]);
  });
});
