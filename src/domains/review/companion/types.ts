// A PR's companion (#898, part 2): the agent of the PR's workshop, kept
// warm while someone looks at the PR, answering what's asked about lines
// selected in Archivos.

export type PrQuestionStatus = 'pending' | 'answering' | 'answered' | 'failed';

export interface PrQuestion {
  id: string;
  headSha: string;
  path: string;
  // The lines selected, on the new side of the diff; null off a line (a
  // rendered Markdown file).
  from: number | null;
  to: number | null;
  quote: string;
  question: string;
  answer: string | null;
  status: PrQuestionStatus;
  error: string | null;
  askedBy: string;
  askedAt: string;
}

export interface Asked {
  repo: string;
  pr: number;
  headSha: string;
  path: string;
  from: number | null;
  to: number | null;
  quote: string;
  question: string;
}

// The companion's process: one per PR.
export interface CompanionRequest {
  repo: string;
  pr: number;
}
