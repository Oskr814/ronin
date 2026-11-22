import type { Actor, Cursor, IdentityRef, Page } from '../contract/common.js';
import { actorOf } from '../contract/common.js';
import type { ActorProfile } from '@platform/db/schema.js';
import { IntegrationError } from '../contract/errors.js';

// What the in-memory fakes share (#501, §10): a clock the test moves, the
// failures it injects, and the change log their cursors read.

export interface Clock {
  now(): Date;
}

export class FakeClock implements Clock {
  private at: number;

  constructor(start: Date | string = '2026-01-05T12:00:00Z') {
    this.at = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.at);
  }

  advance(ms: number): void {
    this.at += ms;
  }

  set(at: Date | string): void {
    this.at = new Date(at).getTime();
  }
}

// The next call of an operation (a method name, or '*' for any) throws the
// given error, once. Queued per operation, in order.
export class Failures {
  private queue = new Map<string, IntegrationError[]>();

  failNext(operation: string, error: IntegrationError): void {
    const list = this.queue.get(operation) ?? [];
    list.push(error);
    this.queue.set(operation, list);
  }

  check(operation: string): void {
    for (const key of [operation, '*']) {
      const error = this.queue.get(key)?.shift();
      if (error) throw error;
    }
  }
}

export interface FakeOptions<Caps> {
  connectionId?: string;
  clock?: Clock;
  capabilities?: Partial<Caps>;
  actor?: { profile: ActorProfile; identity?: IdentityRef | null };
  // How many items a changedSince page holds.
  pageSize?: number;
}

export function fakeActor(actor: FakeOptions<unknown>['actor'], fallback: IdentityRef): Actor {
  return actorOf(actor?.profile ?? 'app', actor?.identity === undefined ? fallback : actor.identity);
}

// Every change to a fake's item takes the next sequence number, and a cursor
// is the last one read: what changed after it is what has a greater one.
export class ChangeLog {
  private seq = 0;

  bump(): number {
    this.seq += 1;
    return this.seq;
  }

  page<T>(items: { seq: number; value: () => T }[], cursor: Cursor | null, pageSize: number): Page<T> {
    const after = parseCursor(cursor);
    const changed = items.filter((i) => i.seq > after).sort((a, b) => a.seq - b.seq);
    const taken = changed.slice(0, pageSize);
    const hasMore = changed.length > taken.length;
    const next = hasMore ? taken[taken.length - 1].seq : Math.max(after, this.seq);

    return { items: taken.map((i) => i.value()), next: String(next), hasMore };
  }
}

function parseCursor(cursor: Cursor | null): number {
  if (cursor === null) return 0;

  const n = Number(cursor);
  if (!Number.isInteger(n) || n < 0) throw new IntegrationError('invalid', `cursor desconocido: ${cursor}`);

  return n;
}

export function notFound(what: string, id: string): IntegrationError {
  return new IntegrationError('not_found', `${what} no existe: ${id}`);
}
