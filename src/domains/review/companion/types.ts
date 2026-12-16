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
  // Asked after an answer, in its thread: the question that opened it.
  parentId: string | null;
  // What ronin read in it as asking for a change: offered, made on a click
  // or once the person agrees to it in a reply.
  proposedChange: string | null;
  // On the question that opens a thread: who resolved it. Null: open.
  resolvedBy: string | null;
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
  parentId?: string | null;
}

// The companion's process: one per PR.
export interface CompanionRequest {
  repo: string;
  pr: number;
}

// A change asked of the companion (#898, part 6): it edits the workshop and
// ronin commits what it wrote there, without pushing. `done`: committed;
// `nothing`: it changed no file (its reply says why); then what became of
// the commit: undone, sent to the PR, discarded or kept on a branch apart.
export type PrChangeStatus = 'pending' | 'working' | 'done' | 'nothing' | 'failed' | 'undone' | 'sent' | 'discarded' | 'kept';

export interface PrChange {
  id: string;
  headSha: string;
  // Where it was asked, if on lines of Archivos.
  path: string | null;
  from: number | null;
  to: number | null;
  quote: string;
  request: string;
  status: PrChangeStatus;
  reply: string | null;
  // Its commit's subject and SHA, and the files it changed.
  subject: string | null;
  commitSha: string | null;
  files: string[];
  error: string | null;
  askedBy: string;
  askedAt: string;
  // From the chat over the preview (6b): the page the person was on, and
  // the element they pointed at.
  page: string | null;
  pick: ChangePick | null;
  // Made from what ronin offered in a question's thread: that question.
  questionId: string | null;
}

export interface ChangePick {
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

export interface ChangeAsked {
  repo: string;
  pr: number;
  headSha: string;
  path: string | null;
  from: number | null;
  to: number | null;
  quote: string;
  request: string;
  page?: string | null;
  pick?: ChangePick | null;
  questionId?: string | null;
}

// keep: ronin puts them on a branch apart when a run of its needs the
// workshop (#1028); bring, drop and redo are what's done with those then.
export type ChangeActionKind = 'send' | 'discard' | 'undo' | 'keep' | 'bring' | 'drop' | 'redo';

export interface PrChangeAction {
  id: string;
  action: ChangeActionKind;
  status: 'pending' | 'running' | 'done' | 'failed';
  // Sent: the PR's new head; kept: the branch.
  result: string | null;
  error: string | null;
  askedBy: string;
  askedAt: string;
}

// How the changes go to the PR (#1028): into one of its commits (folded in
// with a fixup, rewriting the branch), as one new commit, or one per change.
export type SendHow = { into: string } | { squash: string } | { each: true };

// A PR's changes, for the tablero: the ones asked, the last actions, who
// owns the pending ones (one person at a time) and, while ronin has them
// apart (#1028), on which branch and for what run.
export interface ChangesView {
  changes: PrChange[];
  actions: PrChangeAction[];
  owner: string | null;
  kept: { branch: string; why: string | null } | null;
}
