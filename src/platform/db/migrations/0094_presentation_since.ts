import { sql, type Kysely } from 'kysely';

// An analysis of only the commits after an earlier one (#1149, part 4): the
// head that one read. The companion reads the diff from there to this head,
// with the findings already left.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations add column since text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations drop column since`.execute(db);
}
