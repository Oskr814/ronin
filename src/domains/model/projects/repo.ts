import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// The repo, among `repos`, of an issue the model doesn't have yet: its
// project's (an epic, a Linear project), as it was last read. Null when it's
// in none ronin knows, or in several of different repos: a person says which.
export async function repoOfIssue(db: Db, ref: ExternalRef, repos: string[]): Promise<string | null> {
  const rows = await db
    .selectFrom('tracker_projects')
    .select('repo')
    .distinct()
    .where('connection_id', '=', ref.connectionId)
    .where('repo', 'in', repos)
    .where(sql<boolean>`children @> ${JSON.stringify([{ ref: { id: ref.id } }])}::jsonb`)
    .execute();

  return rows.length === 1 ? rows[0].repo : null;
}
