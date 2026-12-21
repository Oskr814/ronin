import { getDb, type Db } from '@platform/db/db.js';

// The numbers of the repo's changes the model has open: every pull request
// ronin opened (publish.ts, through modelWrites().openChange) or a person
// linked to a work by hand (#945). What the tick asks GitHub about, by
// number, instead of listing every open pull request of the repository and
// keeping ronin's: in a repository with thousands of them, that listing
// was most of the tick.
export async function openChangeNumbers(repo: string, db: Db = getDb()): Promise<number[]> {
  const rows = await db
    .selectFrom('changes')
    .innerJoin('projects', 'projects.id', 'changes.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select('external_refs.external_id')
    .where('projects.repo', '=', repo)
    .where('changes.state', '=', 'open')
    .execute();

  const numbers = rows.map((r) => Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)));

  return [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
}
