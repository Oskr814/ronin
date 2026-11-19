import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0038_person_login.ts (#663): each person who uses ronin gets
// their username, the login they enter with; whom the model only knows from
// GitHub, none. Invented people.
describe.skipIf(!TEST_DATABASE_URL)("a person's username", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('fills it from the team and the accounts that enter the dashboard, on the person their GitHub login already was', async () => {
    const migration = await import('./migrations/0038_person_login.js');
    await changingSchema(() => migration.down(db as never));
    const user = async (name: string, github?: string) => {
      const { id } = await db.insertInto('users').values({ name }).returning('id').executeTakeFirstOrThrow();
      if (github)
        await db.insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: github, login: github }).execute();
      return id;
    };
    const ana = await user('Ana', 'ana-dev');
    await user('beto-qa', 'beto-qa');
    await user('alguien', 'alguien');
    await db.insertInto('team_members').values({ user_id: ana, login: 'Ana-Dev' }).execute();
    const account = (id: string, login: string, name: string) =>
      sql`insert into portal_users (id, email, data) values (${id}, ${`${login}@example.com`}, ${JSON.stringify({ login, name })}::jsonb)`.execute(db);
    await account('a1', 'beto-qa', 'Beto');
    await account('a2', 'carla-pm', 'Carla');

    await changingSchema(() => migration.up(db as never));
    const logins = await sql<{ name: string; login: string | null }>`select name, login from users order by id`.execute(db);

    expect(logins.rows).toEqual([
      { name: 'Ana', login: 'ana-dev' },
      { name: 'beto-qa', login: 'beto-qa' },
      { name: 'alguien', login: null },
      { name: 'Carla', login: 'carla-pm' },
    ]);
  });
});
