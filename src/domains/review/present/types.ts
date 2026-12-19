import type { FindingKind } from '../findings/types.js';

// The types of a PR's presentation (#479, light since #898 part 3): what
// more than one file of the domain uses, or other domains and the tablero.

// What a file is about, in the order the presentation tells them.
export const CATEGORIES = ['data', 'logic', 'api', 'ui', 'config', 'tests', 'docs', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];

// What a finding is: something someone reviewing should look at (#1149: anchored, in ../findings).
export { FINDING_KINDS, type FindingKind } from '../findings/types.js';

export interface PresentedFile {
  path: string;
  category: Category;
  // One or two sentences; empty on a trivial file.
  summary: string;
  // Folded with the rest of the trivial ones: imports only, or fewer than
  // TRIVIAL_LINES changed lines with code (light.ts, from the diff).
  trivial: boolean;
  additions: number;
  deletions: number;
}

export interface Finding {
  path: string;
  // Its lines on the new side (`old`: the old one); none for the whole file.
  from?: number;
  to?: number;
  old?: boolean;
  // The exact piece of its first line it's about, as written there; none, the whole line.
  snippet?: string;
  kind: FindingKind;
  title: string;
  text: string;
}

// A question someone reviewing could ask, and where: asked from the
// presentation, it goes to the companion on those lines.
export interface Suggested {
  question: string;
  path: string;
  from?: number;
  to?: number;
}

export interface Presentation {
  summary: string[];
  // In CATEGORIES' order, each file once: the ones the agent left out, under 'other'.
  files: PresentedFile[];
  findings: Finding[];
  questions: Suggested[];
  // What was dropped and why, for the log.
  dropped: string[];
}

export type PresentationStatus = 'pending' | 'running' | 'ready' | 'failed';

// From the workshop's session, which wrote the code, or ronin's reading of someone else's.
export type PresentationSource = 'run' | 'reading';

export interface PresentationRow {
  repo: string;
  pr: number;
  headSha: string;
  status: PresentationStatus;
  source: PresentationSource | null;
  data: Presentation | null;
  error: string | null;
  requestedBy: string;
  requestedAt: string;
  finishedAt: string | null;
}
