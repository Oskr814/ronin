import type { ActorProfile } from '@platform/db/schema.js';

// What every role of the integration contract shares (#501,
// docs/INTEGRATIONS.md §4 and §5). The core talks to Linear, JIRA, GitHub or
// Claude only through these types, and never asks which integration it is:
// what one can or can't do is in its capabilities.

// A thing in an integration, through the connection it was read or written
// with (external_refs: connection_id, kind, external_id, url). The
// connection and not the integration, because two JIRA sites can both have
// an APP-482.
export interface ExternalRef {
  connectionId: string;
  // 'work', 'change', 'comment', 'notification': what the id points at.
  kind: string;
  id: string;
  url?: string;
}

// Opaque: the core stores it (sync_cursors) and hands it back, never reads it.
export type Cursor = string;

// The core's own key for a write (outbox.idempotency_key): repeating the
// write with it returns what the first one wrote and writes nothing new.
export type IdempotencyKey = string;

// What the core knows of a write as it sends it (#548). On its first try
// nothing of it can be out there yet: the integration may skip looking for
// its key before writing. A retry (or a send that may have gone out before
// its answer was lost) always looks. Only the outbox says it, and only for
// keys nothing else writes with.
export interface WriteAttempt {
  firstTry?: boolean;
}

// An account in that integration: a Linear user, a GitHub login, an e-mail
// address (identity_accounts.external_id and login).
export interface IdentityRef {
  id: string;
  login?: string;
}

// A read of what changed after `cursor`. `next` is where the following read
// starts; with `hasMore`, the caller reads again right away (a first sync
// can span many pages). Re-reading with `next` and nothing changed returns
// nothing; an item that changed again comes back, once, as it is now.
export interface Page<T> {
  items: T[];
  next: Cursor;
  hasMore: boolean;
}

// With which account the integration writes (§5). distinctActor says
// whether that account tells ronin apart from a person: false with
// `personal`, where ronin writes as the dev, and then the core signs what it
// writes. `identity` is that account, when the integration knows it.
export interface Actor {
  profile: ActorProfile;
  distinctActor: boolean;
  identity: IdentityRef | null;
}

export function actorOf(profile: ActorProfile, identity: IdentityRef | null = null): Actor {
  return { profile, distinctActor: profile !== 'personal', identity };
}

// A connection's quota, as its integration works it out (#508): an agent's
// subscription, a code host's API calls. The registry keeps it
// (platform/quotas/quotas.ts) without knowing whose it is.
export interface QuotaView {
  exhausted: boolean;
  // How much of the window is used, 0 to 1, when the integration says.
  used: number | null;
  resetAt: Date | null;
}

// What every connection of every role exposes.
export interface Connection<Caps> {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<Caps>;
}

export function sameIdentity(a: IdentityRef | null, b: IdentityRef | null): boolean {
  return a !== null && b !== null && a.id === b.id;
}
