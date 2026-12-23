import type { FindingDetail, FindingKind } from '../findings/types.js';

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

export interface Finding extends FindingDetail {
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
  // About what the person asked to look at above all (#1149, part 3), as the agent says.
  focus?: boolean;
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
  // The findings it left open on the code (#1149, part 3), by their ids,
  // gravest first; and those about what the person asked to look at.
  left?: string[];
  onFocus?: string[];
  // Of the new commits only (part 4): how many it read, and the findings
  // that were there it closed as fixed and found still holding.
  commits?: number;
  fixed?: string[];
  still?: string[];
}

export type PresentationStatus = 'pending' | 'running' | 'ready' | 'failed';

// From the workshop's session, which wrote the code, or ronin's reading of
// someone else's; `review`, an analysis made by the review (#1244), which
// the tick runs, not the companion.
export type PresentationSource = 'run' | 'reading' | 'review';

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
  // Asked for in the chat (#1149, part 3): what to look at above all, and the conversation it was asked in.
  focus: string | null;
  askedIn: string | null;
  // Of the commits after this head only (#1149, part 4): null, the whole PR.
  since: string | null;
}
