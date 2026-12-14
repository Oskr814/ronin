import type { Kysely } from 'kysely';

// Whose issue a row of finding_issues (0075) is: the huella of the finding
// that opened it, normalized (domains/explorations/finding-issues.ts). A
// finding's id isn't enough: the ids start over when an exploration pull
// request closes without merging, and a new F-0002 found the issue of the
// old one. A row with another huella is another finding's, and doesn't
// count. The rows already there have none: they were made before (or
// brought from the ronin:propuesta label), and still count, as then.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('finding_issues').addColumn('fingerprint', 'text').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('finding_issues').dropColumn('fingerprint').execute();
}
