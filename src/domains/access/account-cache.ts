import { getUser } from '@domains/portal/accounts.js';
import type { PortalUser } from '@domains/portal/types.js';

// The account behind each dashboard session (#617), read at most every few
// seconds: the page makes several requests at once. What this process
// changes (a password, a login taken away) it forgets at once.

const TTL_MS = 5_000;
const held = new Map<string, { user: PortalUser | undefined; at: number }>();

export function forgetAccount(id?: string): void {
  if (id) held.delete(id);
  else held.clear();
}

export async function accountOf(id: string, now = Date.now()): Promise<PortalUser | undefined> {
  const hit = held.get(id);
  if (hit && now - hit.at < TTL_MS) return hit.user;
  const user = await getUser(id);
  held.set(id, { user, at: now });
  return user;
}
