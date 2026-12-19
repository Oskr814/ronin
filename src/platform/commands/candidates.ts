import type { Comment } from './comment.js';
import type { ExternalRef } from '../integrations/contract/common.js';

// What the tablero asked for on an issue (#446), read from the commands'
// queue: develop starts spikes and prototypes, spec answers a spec and
// explorations explores.

export interface SpikeCandidate {
  issueNumber: number;
  // None in a repo whose apps ronin doesn't know yet.
  appName?: string;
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
