import type { Kysely } from 'kysely';
import type { Database, ActorProfile } from '@platform/db/schema.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface BlockedThing {
  type: 'work' | 'change';
  id: string;
}

export type Querier = Kysely<Database>;

// Who's behind a change of the model: what wrote it (the core's planner,
// the dashboard, the outbox, the import), on whose behalf, as which
// profile, and when.
export interface EventContext {
  source: string;
  at?: Date;
  connectionId?: string | null;
  onBehalfOf?: string | null;
  actingAs?: ActorProfile | null;
}
