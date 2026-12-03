import type { CommentKind, Comment } from '@platform/github/github.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export type AutoMergeAction = 'on' | 'off';

export interface ConflictsWorkerRequest {
  repo: string;
  prNumber: number;
  // The /resolve-conflicts comment, to answer in its own place; or the
  // command asked from the tablero (#446), to answer there.
  comment?: { id: number; kind: CommentKind };
  command?: string;
}

export interface SpikeCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export interface SpecCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}

export interface ExploreCandidate {
  // A GitHub issue of the repo; null for a work of another tracker (#501,
  // B7e), asked from the tablero.
  issueNumber: number | null;
  // `text`: what to look at besides what the issue asks for.
  work?: { key: string; ref: ExternalRef; text?: string };
  appName: string;
  maxFunctions?: number;
  trigger: Comment[];
}

export interface PrototypeCandidate {
  issueNumber: number;
  appName: string;
  instruction?: string;
  trigger: Comment[];
}
