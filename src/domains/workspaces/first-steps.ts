import { readinessBySlug, workspacesReadiness, type Missing, type Querier } from '@platform/integrations/registry/credentials.js';

// Primeros pasos (#1438): which workspace is still being set up, for the
// card in Hoy and the tour in Ajustes. It keeps nothing of its own: a
// workspace is being set up until it has had its first work. From then on, a
// connection it loses is a fault, and the notice above every page says so.

export interface FirstSteps {
  // Null before the first one is created, or for whoever can't set it up.
  workspace: { slug: string; name: string } | null;
  repos: string[];
  missing: Missing[];
  // Whether another workspace already works: Hoy still has its day to show.
  others: boolean;
}

// The workspaces that have had a work.
export async function workedWorkspaces(db: Querier): Promise<Set<string>> {
  const rows = await db.selectFrom('works').select('workspace_id').distinct().execute();

  return new Set(rows.map((r) => String(r.workspace_id)));
}

export async function hasWorked(db: Querier, workspaceId: string): Promise<boolean> {
  return Boolean(await db.selectFrom('works').select('id').where('workspace_id', '=', workspaceId).limit(1).executeTakeFirst());
}

// The slugs of the ones that have worked, as the views name them.
export async function workedSlugs(db: Querier): Promise<Set<string>> {
  const [worked, all] = await Promise.all([workedWorkspaces(db), db.selectFrom('workspaces').select(['id', 'slug']).execute()]);

  return new Set(all.filter((w) => worked.has(String(w.id))).map((w) => w.slug));
}

export async function firstSteps(db: Querier, key: string): Promise<FirstSteps | null> {
  const [all, worked, states] = await Promise.all([
    db.selectFrom('workspaces').select(['slug', 'name']).orderBy('id').execute(),
    workedSlugs(db),
    workspacesReadiness(db, key),
  ]);
  const others = worked.size > 0;
  if (!all.length) return { workspace: null, repos: [], missing: ['code', 'issues', 'agent'], others };

  const stateOf = (slug: string) => states.find((s) => s.slug === slug);
  const fresh = all.filter((w) => !worked.has(w.slug));
  // With one that works, an empty one is nobody's hurry, nor is a ready one news.
  const next = others ? fresh.find((w) => stateOf(w.slug)?.ready === false) : (fresh.find((w) => stateOf(w.slug)?.ready) ?? fresh[0]);
  if (!next) return null;

  const { missing } = stateOf(next.slug) ?? (await readinessBySlug(db, key, next.slug));

  return { workspace: next, repos: stateOf(next.slug)?.repos ?? [], missing, others };
}
