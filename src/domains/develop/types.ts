// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export type AutoMergeAction = 'on' | 'off';

export interface ConflictsWorkerRequest {
  repo: string;
  prNumber: number;
  // The command asked from the tablero (#446), to answer there.
  command?: string;
  // Asked by the tick when the base a work was delegated on landed
  // (#1040): that branch, and where the work's branch left it.
  landed?: { branch: string; fork?: string };
}

export type { ExploreCandidate, PrototypeCandidate, SpecCandidate, SpikeCandidate } from '@platform/commands/candidates.js';
