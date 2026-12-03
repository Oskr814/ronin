import type { PartKind } from './parts.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface AnswerRequest {
  repo: string;
  questionId: string;
  // The runs that wrote the PR's code (transcript.ts's codeRuns): none for someone else's PR.
  runIds: string[];
  issueNumber?: number;
}

export interface Row {
  t: 'add' | 'del' | 'eq';
  // Its number in the old file (o) and in the new one (n).
  o?: number;
  n?: number;
  text: string;
  // Its hunk, and its change block: the run of added and removed lines it's in.
  hunk: number;
  block?: number;
}

export interface Question {
  question: string;
  answer: string;
}

export interface Part {
  // The lines, in the new file; `old`: in the old one (code only removed).
  from: number;
  to: number;
  old?: boolean;
  name: string;
  text: string;
  // An important one, and what kind of thing it is.
  kind?: PartKind;
  questions?: Question[];
}

// Lines no part explains, as ranges, on the side they're on.
export interface Uncovered {
  from: number;
  to: number;
  old?: boolean;
}

export interface PresentedFile {
  path: string;
  summary: string;
  parts: Part[];
  uncovered: Uncovered[];
  // Changed lines with code on them, and how many of them the parts explain.
  lines: number;
  covered: number;
}

export interface Presentation {
  summary: string[];
  // In the order the walk tells them: the skill's, then any it left out.
  files: PresentedFile[];
  lines: number;
  covered: number;
  // What was dropped and why, for the log and a second pass.
  dropped: string[];
}

export interface PresentRequest {
  repo: string;
  pr: number;
  headSha: string;
  // The runs that wrote its code (transcript.ts's codeRuns): none for someone else's PR.
  runIds: string[];
  issueNumber?: number;
}

export type QuestionStatus = 'pending' | 'answered' | 'failed';

export interface AskedQuestion {
  id: string;
  path: string;
  part: number;
  question: string;
  answer: string | null;
  status: QuestionStatus;
  error: string | null;
  runId: string | null;
  askedBy: string;
  askedAt: string;
}

export type PresentationStatus = 'pending' | 'running' | 'ready' | 'failed';

// From the run that wrote the PR's code, or ronin's reading of someone else's.
export type PresentationSource = 'run' | 'reading';

export interface PresentationRow {
  repo: string;
  pr: number;
  headSha: string;
  status: PresentationStatus;
  source: PresentationSource | null;
  data: Presentation | null;
  error: string | null;
  // The agent runs that made it, for their transcripts.
  runIds: string[];
  requestedBy: string;
  requestedAt: string;
  finishedAt: string | null;
}
