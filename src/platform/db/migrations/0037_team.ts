import { sql, type Kysely } from 'kysely';

// The team in the database (#663), what people.json kept: each person is a
// user (their name, email and who they are in Linear), and their place in
// the team a row of team_members, by the login they enter with today (its
// key in people.json): their role, what they can do in each repo, the
// emails they chose, who added them and when they were last seen. Who
// gets in and the default set: team_settings. Per installation, as the
// file was; per workspace comes later.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users add column email text`.execute(db);
  await sql`alter table users add column linear jsonb`.execute(db);

  await db.schema
    .createTable('team_members')
    .addColumn('user_id', 'bigint', (c) => c.primaryKey().references('users.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull().unique())
    .addColumn('role', 'text', (c) => c.notNull().defaultTo('member'))
    .addColumn('repos', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('notify', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('added_by', 'text')
    .addColumn('added_at', 'timestamptz')
    .addColumn('last_seen_at', 'timestamptz')
    .execute();

  await db.schema
    .createTable('team_settings')
    .addColumn('key', 'text', (c) => c.primaryKey())
    .addColumn('value', 'jsonb', (c) => c.notNull())
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('team_settings').execute();
  await db.schema.dropTable('team_members').execute();
  await sql`alter table users drop column linear`.execute(db);
  await sql`alter table users drop column email`.execute(db);
}
