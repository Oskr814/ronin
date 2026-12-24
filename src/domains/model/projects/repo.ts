import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// The repo, among `repos`, of an issue the model doesn't have yet: where
// ronin already works on others of its project (an epic, a Linear project).
// Null when it works on none, or in several repos: a person says which.
//
// Never the project's own `repo`: the sidebar's search keeps one there with
// the workspace's first, only for its page to open, and it stays.
export async function repoOfIssue(db: Db, ref: ExternalRef, repos: string[]): Promise<string | null> {
  const rows = await db
    .selectFrom('tracker_projects')
    .innerJoin('works', 'works.tracker_project_id', 'tracker_projects.id')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .select('projects.repo')
    .distinct()
    .where('tracker_projects.connection_id', '=', ref.connectionId)
    .where('projects.repo', 'in', repos)
    // One discarded may have been delegated in the wrong repo.
    .where('works.state', '!=', 'discarded')
    .where(sql<boolean>`tracker_projects.children @> ${JSON.stringify([{ ref: { id: ref.id } }])}::jsonb`)
    .execute();

  return rows.length === 1 ? rows[0].repo : null;
}
