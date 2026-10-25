import { sql, type Kysely } from 'kysely';

// The releases from before Novedades (#462) were already told the old way
// («Ya está en la aplicación», to each request's person): marked announced,
// with an empty entry, so the first tick after deploying neither emails every
// person of the portal about them nor writes their entries. Novedades starts
// with the next release.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update deploys set notified_at = coalesce(ended_at, at) where notified_at is null and state <> 'running'`.execute(db);
  await sql`
    insert into portal_updates (repo, tag, data)
    select repo, tag, jsonb_build_object('repo', repo, 'tag', tag, 'state', 'ready', 'attempts', 1, 'summaries', '{}'::jsonb, 'items', '[]'::jsonb, 'prIssues', '{}'::jsonb, 'createdAt', now()::text)
    from deploys where not prerelease and state <> 'running'
    on conflict (repo, tag) do nothing`.execute(db);
}

export async function down(): Promise<void> {
  // Nothing to undo: which releases were announced isn't kept elsewhere.
}
