import { sql, type Kysely } from 'kysely';

// Findings anchored to a PR's code (#1149, part 1): each on its lines and
// the text of its first line, so a new commit moves it where its line went
// instead of starting over. Kept until a person or a commit resolves them.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_findings')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('path', 'text', (c) => c.notNull())
    // The diff's side its lines are numbered on: the new file, or the old one for something removed.
    .addColumn('side', 'text', (c) =>
      c
        .notNull()
        .defaultTo('new')
        .check(sql`side in ('new', 'old')`),
    )
    .addColumn('line_from', 'integer', (c) => c.notNull())
    .addColumn('line_to', 'integer', (c) => c.notNull())
    // The exact piece underlined, within line_from; null, the whole line.
    .addColumn('snippet', 'text')
    // line_from's whole text when it was seen: the anchor a new head looks for.
    .addColumn('line_text', 'text', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull().check(sql`kind in ('bug', 'risk', 'behavior', 'decision', 'assumption', 'shortcut', 'covered')`))
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    // resolved: by a person; fixed: by a commit; stale: its line changed and wasn't found again.
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .defaultTo('open')
        .check(sql`status in ('open', 'resolved', 'fixed', 'stale')`),
    )
    // The workshop's run, ronin's reading, or the answer to a question.
    .addColumn('origin', 'text', (c) => c.notNull().check(sql`origin in ('run', 'reading', 'question')`))
    // The head it was found at: never changes, unlike seen_sha.
    .addColumn('found_sha', 'text', (c) => c.notNull())
    // The head it was last placed at: where it was seen or, stale, where its line changed.
    .addColumn('seen_sha', 'text', (c) => c.notNull())
    // The commit that resolved it, when status is fixed.
    .addColumn('fixed_sha', 'text')
    .addColumn('resolved_by', 'text')
    .addColumn('resolved_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('pr_findings_pr').on('pr_findings').columns(['repo', 'pr']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pr_findings').execute();
}
