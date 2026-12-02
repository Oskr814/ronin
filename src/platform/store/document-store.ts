import { sql, type Kysely } from 'kysely';
import type { Db } from '../db/db.js';
import { onStore, takeTurn, type StoreLock, type Trx } from './backend.js';

// Documents numbered 1, 2, 3… across every repo (a meeting, a portal
// request), each read and written whole: a row each in `table`, the
// document in its `data` column with a few columns beside it to filter on.

export interface NumberedDoc {
  number: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentStoreSpec<T extends NumberedDoc> {
  table: 'meetings' | 'portal_requests';
  // The key a new number takes turns on.
  lock: StoreLock;
  // The row's columns besides number, data and the dates.
  columns: (doc: T) => Record<string, string>;
  // What updating one that isn't there throws.
  missing: () => never;
}

// A check run under the lock a new number takes, in its transaction, before
// the number is given.
export type CreateCheck = (trx: Trx) => Promise<void>;

export function documentStore<T extends NumberedDoc>(spec: DocumentStoreSpec<T>) {
  const rowOf = (doc: T) => ({
    number: doc.number,
    ...spec.columns(doc),
    data: JSON.stringify(doc),
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  });
  // The table without its types: each store brings its own columns.
  const table = (db: Db | Trx) => db as unknown as Kysely<Record<string, { number: number; data: unknown }>>;

  return {
    get(n: number): Promise<T | undefined> {
      if (!Number.isInteger(n) || n < 1) return Promise.resolve(undefined);
      return onStore(async (db) => (await table(db).selectFrom(spec.table).select('data').where('number', '=', n).executeTakeFirst())?.data as T | undefined);
    },

    // By number.
    list(): Promise<T[]> {
      return onStore(async (db) => (await table(db).selectFrom(spec.table).select('data').orderBy('number').execute()).map((r) => r.data as T));
    },

    // The ones whose `column` is `value`, by number; `keep` is the same
    // filter on the files.
    listWhere(column: string, value: string, keep: (doc: T) => boolean): Promise<T[]> {
      return onStore(async (db) =>
        (
          await table(db)
            .selectFrom(spec.table)
            .select('data')
            .where(column as 'number', '=', value as never)
            .orderBy('number')
            .execute()
        ).map((r) => r.data as T),
      );
    },

    // Changes one through `fn`, taking turns with anyone else changing it;
    // its updatedAt is now.
    update<R>(n: number, fn: (doc: T) => R | Promise<R>): Promise<R> {
      const change = async (doc: T) => {
        const result = await fn(doc);
        doc.updatedAt = new Date().toISOString();
        return result;
      };
      return onStore((db) =>
        db.transaction().execute(async (trx) => {
          const row = await table(trx).selectFrom(spec.table).select('data').where('number', '=', n).forUpdate().executeTakeFirst();
          if (!row) spec.missing();
          const doc = row!.data as T;
          const result = await change(doc);
          const { number: _n, created_at: _c, ...rest } = rowOf(doc);
          await table(trx)
            .updateTable(spec.table)
            .set(rest as never)
            .where('number', '=', n)
            .execute();
          return result;
        }),
      );
    },

    // A new one with the next number: `build` writes whatever goes with it
    // besides the document (a meeting's notes, a request's images) before
    // it's saved, so none is left without them.
    create(build: (number: number) => Promise<T>, check?: CreateCheck): Promise<T> {
      return onStore((db) =>
        db.transaction().execute(async (trx) => {
          await takeTurn(trx, spec.lock);
          await check?.(trx);
          const { last } = await table(trx)
            .selectFrom(spec.table)
            .select((eb) => eb.fn.coalesce(eb.fn.max('number'), sql<number>`0`).as('last'))
            .executeTakeFirstOrThrow();
          const doc = await build(Number(last) + 1);
          await table(trx)
            .insertInto(spec.table)
            .values(rowOf(doc) as never)
            .execute();
          return doc;
        }),
      );
    },
  };
}
