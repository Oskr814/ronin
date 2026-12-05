import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0057_block_cause.ts (#839): the blocks already there get their
// cause from their sentence.
describe.skipIf(!TEST_DATABASE_URL)('the cause of a block', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('reads it from the sentence of the ones ronin opened, and leaves the rest without one', async () => {
    const migration = await import('./migrations/0057_block_cause.js');
    await sql`alter table blocks drop column cause`.execute(db);
    const blocks: Array<[string, string | null]> = [
      ['labeled', 'ronin necesita información para seguir con este issue'],
      ['labeled', 'La misma falla de CI se repite: fix-e2e no la está cambiando'],
      ['labeled', 'E2E fallando persistentemente tras el límite de reintentos'],
      ['labeled', 'Hay slices sin pull request abierto ni mergeado: probablemente se cerró uno sin mergear'],
      ['labeled', 'El checklist de slices está vacío — el seed/plan inicial nunca corrió'],
      ['labeled', null],
      ['write_failed', 'issues.assign: GitHub: falló'],
    ];
    for (const [i, [reason, detail]] of blocks.entries())
      await sql`insert into blocks (entity_type, entity_id, reason, detail) values ('work', ${i + 1}, ${reason}, ${detail})`.execute(db);

    await migration.up(db as never);

    const rows = await sql<{ cause: string | null }>`select cause from blocks order by entity_id`.execute(db);
    expect(rows.rows.map((r) => r.cause)).toEqual(['needs_info', 'same_failure', 'checks_failing', 'orphan_task', 'empty_checklist', null, null]);
  });
});
