// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface Reach {
  role?: string;
  viewport?: 'desktop' | 'mobile';
  steps?: string;
  // One capture of bin/ronin-shots.mjs's script that reached it (#411).
  script?: unknown;
}

export interface Entry {
  // S1, S2… for screens, T1… for traps: what the agents name them by.
  id: string;
  // What it's based on: when one of these changed since `commit`, it's to
  // be checked before trusting it.
  files: string[];
  commit: string;
  updatedAt: string;
  usedAt: string;
}

export interface Screen extends Entry {
  route: string;
  name: string;
  components: string[];
  endpoints: string[];
  entities: string[];
  reach?: Reach;
}

// A part of the code (#442): Z1, Z2…
export interface Zone extends Entry {
  name: string;
  summary: string;
  // Endpoints, entities, events, other zones: what it talks to.
  connects: string[];
  // Which tests cover it, with what command and which services.
  tests?: string;
}

// What an agent left in its JSON, already parsed (parseLearned).
export interface Learned {
  used: string[];
  screens: Array<Omit<Screen, 'id' | 'commit' | 'updatedAt' | 'usedAt'> & { id?: string; capture?: number }>;
  zones: Array<Omit<Zone, 'id' | 'commit' | 'updatedAt' | 'usedAt'> & { id?: string }>;
  traps: Array<{ id?: string; text: string; files: string[] }>;
  removed: string[];
}

export interface KnowledgeForRun {
  index: string;
  // Where the run finds the detail, inside its own output dir.
  path?: string;
  // On, with nothing in it yet: the run is told so, and what it learns
  // starts it.
  empty?: true;
}

export type FindingDecisionKind = 'aprobar' | 'rechazar';

export interface FindingDecision {
  ficha: string;
  decision: FindingDecisionKind;
  reason: string | null;
  by: string;
  at: string;
  applied: boolean;
}
