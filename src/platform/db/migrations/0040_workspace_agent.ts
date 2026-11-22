import { sql, type Kysely } from 'kysely';

// A workspace's agents (#713): `agent` in workspaces, { model?, effort? }, for
// the runs of all its repos, as its default agent already is. A repo's own
// (`agent` in its entry) stays only where the workspace says nothing. Where
// every repo of a workspace had the same model, or the same effort, it
// becomes the workspace's, and those repos lose it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table workspaces add column agent jsonb not null default '{}'::jsonb`.execute(db);

  const projects = (
    await sql<{ id: string; workspace_id: string; config: Record<string, unknown> }>`
      select id, workspace_id, config from projects where archived_at is null`.execute(db)
  ).rows;
  const byWorkspace = new Map<string, typeof projects>();
  for (const p of projects) byWorkspace.set(p.workspace_id, [...(byWorkspace.get(p.workspace_id) ?? []), p]);

  for (const [workspace, list] of byWorkspace) {
    const agent: Record<string, string> = {};
    for (const key of ['model', 'effort'] as const) {
      const values = list.map((p) => (p.config.agent as Record<string, unknown> | undefined)?.[key]);
      const first = values[0];
      if (typeof first === 'string' && first && values.every((v) => v === first)) agent[key] = first;
    }
    if (!Object.keys(agent).length) continue;
    await sql`update workspaces set agent = ${JSON.stringify(agent)}::jsonb where id = ${workspace}`.execute(db);
    for (const p of list) {
      const own = { ...((p.config.agent as Record<string, unknown> | undefined) ?? {}) };
      for (const key of Object.keys(agent)) delete own[key];
      const config = { ...p.config };
      if (Object.keys(own).length) config.agent = own;
      else delete config.agent;
      await sql`update projects set config = ${JSON.stringify(config)}::jsonb where id = ${p.id}`.execute(db);
    }
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table workspaces drop column agent`.execute(db);
}
