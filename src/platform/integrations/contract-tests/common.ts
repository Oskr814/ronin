import { expect } from 'vitest';
import type { Connection, Cursor, Page } from '../contract/common.js';
import { IntegrationError, type IntegrationErrorCode } from '../contract/errors.js';

// What the contract batteries share (#501, §10).

export async function expectIntegrationError(promise: Promise<unknown>, code: IntegrationErrorCode): Promise<IntegrationError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `esperaba un IntegrationError ${code}`).toBeInstanceOf(IntegrationError);
  expect((error as IntegrationError).code).toBe(code);

  return error as IntegrationError;
}

// Reads every page from the cursor on, as the core does.
export async function readAll<T>(read: (cursor: Cursor | null) => Promise<Page<T>>, cursor: Cursor | null): Promise<{ items: T[]; next: Cursor }> {
  const items: T[] = [];
  let page = await read(cursor);
  items.push(...page.items);
  while (page.hasMore) {
    page = await read(page.next);
    items.push(...page.items);
  }

  return { items, next: page.next };
}

export function expectActorConsistent(connection: Connection<unknown>): void {
  expect(connection.connectionId).toBeTruthy();
  expect(['app', 'service_account', 'personal']).toContain(connection.actor.profile);
  expect(connection.actor.distinctActor).toBe(connection.actor.profile !== 'personal');
}

// An optional operation exists iff its capability says so.
export function expectOptional(connection: object, operation: string, capability: boolean): void {
  expect(typeof (connection as Record<string, unknown>)[operation] === 'function', `${operation} existe iff su capacidad`).toBe(capability);
}
