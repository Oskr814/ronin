import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ItemDetail } from './types.js';

// The page of each issue and pull request, in the base (#1293, 0114): one
// opened before opens at once, and is read again behind it.

export const KEEP_DAYS = 30;

export async function loadItemDoc(db: Db, key: string): Promise<ItemDetail | null> {
  const row = await db.selectFrom('item_docs').select('doc').where('key', '=', key).executeTakeFirst();

  return row ? (row.doc as unknown as ItemDetail) : null;
}

export async function saveItemDoc(db: Db, key: string, { error: _error, ...doc }: ItemDetail): Promise<void> {
  const values = { doc: JSON.stringify(doc), used_at: new Date().toISOString() };
  await db
    .insertInto('item_docs')
    .values({ key, ...values })
    .onConflict((oc) => oc.column('key').doUpdateSet(values))
    .execute();
}

// The ones nobody opened in a month: they're read again if someone does.
export async function pruneItemDocs(db: Db, days = KEEP_DAYS): Promise<number> {
  const gone = await db
    .deleteFrom('item_docs')
    .where('used_at', '<', sql<Date>`now() - make_interval(days => ${days})`)
    .executeTakeFirst();

  return Number(gone.numDeletedRows);
}
