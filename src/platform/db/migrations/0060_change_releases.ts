import { sql, type Kysely } from 'kysely';

// The releases each pull request went out in (#838): what `deploys` leaves
// in the model instead of writing in the portal's requests. One row per
// PR and tag, with the release's kind and how its deploy went: published,
// deployed or failed, and when it ended. By the PR's number in its repo,
// as the releases read them, whether the model has its change or not.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('change_releases')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('tag', 'text', (c) => c.notNull())
    .addColumn('prerelease', 'boolean', (c) => c.notNull())
    .addColumn('state', 'text', (c) => c.notNull())
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .addPrimaryKeyConstraint('change_releases_pk', ['repo', 'pr', 'tag'])
    .execute();
  await db.schema.createIndex('change_releases_tag').on('change_releases').columns(['repo', 'tag']).execute();

  // The releases ronin already registered, with the PRs they carried: a
  // deploy still going when this runs ends in the model like any other.
  // Unknown (no workflow) stays published.
  await sql`
    insert into change_releases (repo, pr, tag, prerelease, state, at, ended_at)
    select d.repo, (c->>'pr')::int, d.tag, d.prerelease,
           case d.state when 'deployed' then 'deployed' when 'failed' then 'failed' else 'published' end,
           d.at, d.ended_at
    from deploys d, jsonb_array_elements(d.changes) c
    where c->>'pr' ~ '^[0-9]+$'
    on conflict do nothing
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('change_releases').execute();
}
