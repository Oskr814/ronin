import { sql, type Kysely } from 'kysely';

// The variables a person gives a PR's preview (#1162), for its app's
// processes. Each value is sealed, and its row goes with the preview. A
// table of its own, so a backup can leave its rows out.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table preview_vars (
      repo text not null,
      pr integer not null,
      name text not null,
      value_sealed text not null,
      set_by text not null,
      set_at timestamptz not null default now(),
      primary key (repo, pr, name)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table preview_vars`.execute(db);
}
