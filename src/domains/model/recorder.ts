import type { Transaction } from 'kysely';
import type { Database } from '@platform/db/schema.js';
import type { Counts } from './types.js';

// What every write of the import shares: the transaction, how many rows of
// each table it created, changed or left as they were, and the event each
// row it creates or changes writes (§7: source 'import', or 'portal' for
// the portal keeping its request, #839). A pass with nothing new writes
// nothing, events included.

export type Trx = Transaction<Database>;

export class Recorder {
  readonly counts: Record<string, Counts> = {};

  constructor(
    readonly trx: Trx,
    readonly source: 'import' | 'portal' = 'import',
  ) {}

  count(table: string, outcome: keyof Counts, n = 1): void {
    const c = (this.counts[table] ??= { created: 0, updated: 0, unchanged: 0, removed: 0 });
    c[outcome] += n;
  }

  async event(
    entityType: string | null,
    entityId: string | null,
    kind: string,
    payload: Record<string, unknown>,
    connectionId: string | null = null,
  ): Promise<void> {
    await this.trx
      .insertInto('events')
      .values({
        source: this.source,
        connection_id: connectionId,
        entity_type: entityType,
        entity_id: entityId,
        kind,
        payload: JSON.stringify(payload),
      })
      .execute();

    this.count('events', 'created');
  }
}

// JSON with its keys sorted, so two objects that jsonb keeps the same
// compare the same.
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);

  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }

  return value;
}

export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

// The fields of `want` that `have` says otherwise, each with what GitHub
// (or ronin's tables) says and what the model has.
export function changedFields(want: object, have: object): { expected: Record<string, unknown>; found: Record<string, unknown> } | null {
  const expected: Record<string, unknown> = {};
  const found: Record<string, unknown> = {};
  const w = want as Record<string, unknown>;
  const h = have as Record<string, unknown>;

  for (const key of Object.keys(w)) {
    if (!same(w[key], h[key])) {
      expected[key] = w[key];
      found[key] = h[key];
    }
  }

  return Object.keys(expected).length ? { expected, found } : null;
}
