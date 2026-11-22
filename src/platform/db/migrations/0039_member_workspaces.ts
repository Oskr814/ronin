import { sql, type Kysely } from 'kysely';

// A member's role by workspace (#713): `workspaces` in team_members, by slug,
// { role?, desplegar? }, for every repo of the workspace; `repos` keeps
// each repo's own, as an exception. What was given repo by repo before
// still reads the same (access/team.ts). Where a member had the same set
// and the same deploy in every repo of a workspace, it becomes their role
// there, and those repos lose their own.
type Grant = { set?: string; hidden?: boolean; custom?: unknown; desplegar?: boolean; role?: string };

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table team_members add column workspaces jsonb not null default '{}'::jsonb`.execute(db);

  const projects = (
    await sql<{ repo: string; slug: string }>`
      select p.repo, w.slug from projects p join workspaces w on w.id = p.workspace_id where p.archived_at is null`.execute(db)
  ).rows;
  const bySlug = new Map<string, string[]>();
  for (const p of projects) bySlug.set(p.slug, [...(bySlug.get(p.slug) ?? []), p.repo]);

  const members = (await sql<{ user_id: string; repos: Record<string, Grant> }>`select user_id, repos from team_members`.execute(db)).rows;
  for (const m of members) {
    const repos = { ...m.repos };
    const workspaces: Record<string, { role: string; desplegar?: boolean }> = {};
    for (const [slug, list] of bySlug) {
      const grants = list.map((repo) => repos[repo]);
      const first = grants[0];
      // Only plain grants: a set, or hidden; Personalizado stays as it was.
      const roleOf = (g: Grant | undefined) => (g?.custom ? null : g?.hidden ? 'ninguno' : (g?.set ?? null));
      const role = roleOf(first);
      if (!role || grants.some((g) => roleOf(g) !== role || Boolean(g?.desplegar) !== Boolean(first?.desplegar))) continue;
      workspaces[slug] = { role, ...(first?.desplegar && role !== 'ninguno' ? { desplegar: true } : {}) };
      for (const repo of list) delete repos[repo];
    }
    if (!Object.keys(workspaces).length) continue;
    await sql`update team_members set workspaces = ${JSON.stringify(workspaces)}::jsonb, repos = ${JSON.stringify(repos)}::jsonb where user_id = ${m.user_id}`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table team_members drop column workspaces`.execute(db);
}
