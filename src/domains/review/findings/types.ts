import type { FindingConfidence, FindingSeverity } from '../types.js';

// Findings anchored to a PR's code (#1149): what someone reviewing should
// look at, underlined on the lines it's about. Left by the session that
// wrote the code, by ronin's reading of someone else's PR, or by the answer
// to a question; kept until a person or a commit resolves them.

// From the gravest to the lightest; the order the agent writes them in and
// the one the cap keeps. 'covered' isn't a finding: it marks what the code
// does cover, in the answer to a question, and is never pending.
export const FINDING_KINDS = ['bug', 'risk', 'behavior', 'decision', 'assumption', 'shortcut', 'covered'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

// The kinds of the presentation before #1149, as the new ones: what was
// left out (alternative) and a chosen value (parameter) were explained
// choices; what was left untested may fail in a case the PR doesn't cover.
const LEGACY: Record<string, FindingKind> = { alternative: 'decision', parameter: 'decision', untested: 'risk' };

export function kindOf(value: unknown): FindingKind | undefined {
  if (typeof value !== 'string') return undefined;

  return FINDING_KINDS.find((k) => k === value) ?? LEGACY[value];
}

export const gravity = (kind: FindingKind) => FINDING_KINDS.indexOf(kind);

// 'resolved' by a person, 'fixed' by a commit; 'stale' when its line
// changed and it couldn't be found again.
export const FINDING_STATUSES = ['open', 'resolved', 'fixed', 'stale'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

// The workshop's run, ronin's reading (asked in the chat), or a question's answer.
export const FINDING_ORIGINS = ['run', 'reading', 'question'] as const;
export type FindingOrigin = (typeof FINDING_ORIGINS)[number];

export type FindingSide = 'new' | 'old';

// What the review says of a finding besides its text; a mark of the chat, or
// one from before it was kept, has none.
export interface FindingDetail {
  severity?: FindingSeverity;
  // None on a decision: there's nothing to be sure of.
  confidence?: FindingConfidence;
  // What it suggests, in a sentence or two, and its code.
  fix?: string;
  fixCode?: string;
}

export interface StoredFinding {
  id: string;
  repo: string;
  pr: number;
  path: string;
  side: FindingSide;
  lineFrom: number;
  lineTo: number;
  // The exact piece underlined, within lineFrom; null, the whole line.
  snippet: string | null;
  // lineFrom's whole text when it was seen: what anchors it.
  lineText: string;
  kind: FindingKind;
  title: string;
  text: string;
  severity: FindingSeverity | null;
  confidence: FindingConfidence | null;
  fix: string | null;
  fixCode: string | null;
  status: FindingStatus;
  origin: FindingOrigin;
  // The head it was last placed at: where it was seen, or, stale, where its line changed.
  // The head it was found at; seenSha, where it was last placed.
  foundSha: string;
  seenSha: string;
  // The commit that resolved it ('fixed').
  fixedSha: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Added to the chat or talked about (part 5): a «covered» mark stays shown.
  talked: boolean;
}

// An answer of the chat that marked the code (part 5): the conversation, the
// person's message it answers, and the findings and marks it left or pointed to.
export interface FindingAnswer {
  conversation: string;
  n: number;
  ids: string[];
}
