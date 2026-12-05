import type { Scope } from '@platform/agents/scope.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export type ReviewLevel = 'review' | 'shadow' | 'tacit' | 'free';

export interface LevelRow {
  repo: string;
  app: string;
  scope: Scope;
  level: ReviewLevel;
  since: string;
  by: string;
  why?: string;
  tacitHours?: number;
}

export interface Outcome {
  repo: string;
  pr: number;
  app: string | null;
  source: 'portal' | 'issue';
  requestNumber?: number;
  issueNumber?: number;
  estimated: Scope | null;
  actual: Scope;
  reasons: string[];
  deviation: Deviation | null;
  files: number;
  mergedAt: string;
}

export interface Deviation {
  files: string[];
  zones: string[];
}

export interface Shadowed {
  app: string;
  scope: Scope;
  // A portal request's, or the PR of a work's change (#839).
  request?: number;
  pr?: number;
  // Undefined while it waits for a dev's decision.
  agreed?: boolean;
}

// A case that keeps a scope from being ready, to open and look at: a merged
// change that came out bigger than estimated or went past its proposal, or a
// request in shadow where the dev decided otherwise.
export interface Miss {
  pr?: number;
  request?: number;
  why: string;
}

export interface Readiness {
  app: string;
  scope: Scope;
  level: string;
  cases: number;
  clean: number;
  shadowCases: number;
  shadowAgreed: number;
  // In shadow, still waiting for a dev.
  shadowPending: number;
  misses: Miss[];
  ready: boolean;
}
