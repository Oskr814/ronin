import type { Cursor } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';

// The cursor: from when to read, the works already read at that exact
// moment, and, in the middle of a read of several pages, where it goes.
export interface LinearCursor {
  since: string;
  seen: string[];
  after?: string;
  // While paging: the latest change read so far, and its works.
  max?: string;
  maxIds?: string[];
}

const EPOCH = '1970-01-01T00:00:00.000Z';
export const encode = (c: LinearCursor): Cursor => Buffer.from(JSON.stringify(c)).toString('base64url');
export function decode(cursor: Cursor | null): LinearCursor {
  if (!cursor) return { since: EPOCH, seen: [] };
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as LinearCursor;
    if (typeof c.since !== 'string' || !Array.isArray(c.seen)) throw new Error('sin since');
    return c;
  } catch {
    throw new IntegrationError('invalid', 'ese cursor no es de Linear');
  }
}
