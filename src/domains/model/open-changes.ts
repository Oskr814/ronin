import { sql } from 'kysely';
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

  return numbersOf(rows);
}

// The number of the branch's open change as the base has it, without asking
// GitHub: the model's, or the one the repository's last read lists (0113).
// null when neither has it: it may have been opened since. A fork's branch
// with the same name isn't it.
export async function openChangeOfBranch(repo: string, branch: string, db: Db = getDb()): Promise<number | null> {
  const ofModel = await db
    .selectFrom('changes')
    .innerJoin('projects', 'projects.id', 'changes.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select('external_refs.external_id')
    .where('projects.repo', '=', repo)
    .where('changes.branch', '=', branch)
    .where('changes.state', '=', 'open')
    .execute();
  const listed = await db
    .selectFrom('repo_changes')
    .select('number')
    .where('repo', '=', repo)
    .where('state', '=', 'open')
    .where(sql<string>`shown->>'headRefName'`, '=', branch)
    .where(sql<string>`shown->>'fork'`, 'is', null)
    .execute();

  return [...numbersOf(ofModel), ...listed.map((r) => r.number)].sort((a, b) => b - a)[0] ?? null;
}

function numbersOf(rows: Array<{ external_id: string }>): number[] {
  const numbers = rows.map((r) => Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)));

  return [...new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
}
