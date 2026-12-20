import { sql, type Kysely } from 'kysely';

// What a task's run left for ronin to publish (#1220): the commit, kept in
// ronin's repo under refs/ronin/staged/<branch>, and the pull request it
// opens on it, until ronin pushes the branch and opens it. One per task.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table staged_changes (
      task_id bigint primary key references tasks(id) on delete cascade,
      branch text not null,
      base text not null,
      sha text not null,
      lease text,
      title text,
      body text,
      closes boolean not null default false,
      staged_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table staged_changes`.execute(db);
}
