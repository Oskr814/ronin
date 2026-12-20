import { sql, type Kysely } from 'kysely';

// Why ronin blocked, in a block of the model (#839): Métricas groups the
// blocks by it instead of reading their sentence. The blocks already there
// get it from their sentence, the way Métricas grouped them until now.
const FROM_DETAIL: Array<[string, string]> = [
  ['necesita información', 'needs_info'],
  ['review sin converger', 'review_not_converging'],
  ['CI nunca reportó', 'checks_never_reported'],
  ['misma falla de CI', 'same_failure'],
  ['E2E sin converger', 'not_converging'],
  ['E2E|falla de CI', 'checks_failing'],
  ['retarget', 'base_not_root'],
  // tone: keep, the sentences as they were written.
  ['checklist de slices|no tiene slices', 'empty_checklist'],
  // tone: keep, the sentences as they were written.
  ['slices sin (PR|pull request)', 'orphan_task'],
  ['Excepción no manejada', 'exception'],
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table blocks add column cause text`.execute(db);

  // The first that matches, as Métricas did.
  for (const [pattern, cause] of FROM_DETAIL)
    await sql`update blocks set cause = ${cause} where reason = 'labeled' and cause is null and detail ~* ${pattern}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table blocks drop column cause`.execute(db);
}
