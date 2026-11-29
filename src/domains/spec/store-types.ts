// What a spec's conversation keeps (store.ts): its session, its messages
// and its files, as the dashboard and the process read them.

export type SpecStatus = 'starting' | 'open' | 'idle' | 'closed';
export type SpecOutcome = 'merged' | 'stopped' | 'failed';
// Its pull request: asked for, being opened (the spec checked first), open.
export type PrState = 'requested' | 'opening' | 'open';

// A file of the draft, as Archivos shows it.
export interface SpecFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  // The answer that last changed it, by its number.
  changedIn: number | null;
  // The whole file, when it's Markdown and not too big: Archivos shows it rendered.
  content?: string;
}

export interface SpecAttachment {
  name: string;
  type: string;
  size: number;
  // Where it's kept, in ronin's data: never shown to the dashboard.
  path: string;
}

export interface SpecSuggestion {
  text: string;
  recommended: boolean;
}

export interface SpecChange {
  file: string;
  section: string;
}

export type MessageStatus = 'queued' | 'taken' | 'done' | 'working' | 'failed' | 'notice';

export interface SpecMessage {
  n: number;
  author: string;
  text: string;
  attachments: SpecAttachment[];
  status: MessageStatus;
  steps: string[];
  suggestions: SpecSuggestion[];
  changed: SpecChange[];
  createdAt: string;
  endedAt: string | null;
}

export interface SpecSession {
  id: string;
  repo: string;
  // The issue as its branch names it: a GitHub issue's number, or a work's key in lowercase.
  issue: string;
  issueNumber: number | null;
  issueKey: string;
  workId: string | null;
  item: string;
  appName: string | null;
  requestedBy: string;
  status: SpecStatus;
  outcome: SpecOutcome | null;
  branch: string;
  baseSha: string | null;
  specDir: string;
  checkout: string | null;
  pid: number | null;
  agentSession: string | null;
  files: SpecFile[];
  prNumber: number | null;
  prState: PrState | null;
  prRequestedBy: string | null;
  headSha: string | null;
  costUsd: number;
  agentMs: number;
  error: string | null;
  stoppedBy: string | null;
  startedAt: string;
  activeAt: string;
  endedAt: string | null;
}

// The worker that starts a session's process (worker.ts), by its name for
// launchWorker: importing worker.ts would run it in the importer's process.
export const SPEC_WORKER = 'domains/spec/worker';

// What the bus says when something of a session changed: the dashboard
// reads it again, and its process (when it's up) looks for new messages.
export const SPEC_EVENT = 'spec';

export const RONIN = 'ronin';

// A spec under way, as the sidebar and the item's actions read it.
export interface SpecView {
  id: string;
  issue: string;
  requestedBy: string;
  // ronin is answering, or has messages to answer.
  working: boolean;
  prNumber: number | null;
  prState: PrState | null;
  // Whether ronin wrote anything yet: the pull request opens on something.
  drafted: boolean;
}
