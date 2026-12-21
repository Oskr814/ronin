import type { Attachment } from '@platform/agents/conversation/attachments.js';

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

export type SpecAttachment = Attachment;

export interface SpecSuggestion {
  text: string;
  recommended: boolean;
}

// A question of an answer (#1219): a word for its step, the question, why it
// matters, and the answers it suggests. Up to four in an answer, answered at once.
export interface SpecQuestion {
  header: string;
  text: string;
  why: string;
  options: SpecSuggestion[];
}

export interface SpecChange {
  file: string;
  section: string;
}

// A message of the team: queued; told to the agent in the middle of an answer (#931); taken by the answer; done.
export type MessageStatus = 'queued' | 'told' | 'taken' | 'done' | 'working' | 'failed' | 'notice';

export interface SpecMessage {
  n: number;
  author: string;
  text: string;
  attachments: SpecAttachment[];
  status: MessageStatus;
  steps: string[];
  suggestions: SpecSuggestion[];
  // Its questions, and how many more are left for after them (#1219).
  questions: SpecQuestion[];
  later: number;
  // What it said between steps, apart from its answer.
  said: string;
  changed: SpecChange[];
  createdAt: string;
  endedAt: string | null;
  // What the page offered who wrote it, when it offered something (#1086).
  offered?: SpecOffered;
}

// What a person may have ronin ask for from the spec (#1086): Aprobar el
// spec, on its pull request, and the issue's conversation where
// the card goes. The API reads it when they write; the session can't.
export interface SpecOffered {
  conversation: string;
  actions: Array<{ action: string; item: string }>;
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
  // Who the process is, beyond its pid (workers/process.ts).
  pidMark: string | null;
  agentSession: string | null;
  files: SpecFile[];
  prNumber: number | null;
  prState: PrState | null;
  prRequestedBy: string | null;
  headSha: string | null;
  // The workspace's specs git it writes to (#1141); null: a branch of the product repo and its pull request, as before.
  specRepo: string | null;
  // Approved in ronin (#1141), and how its work's start went.
  approvedBy: string | null;
  approvedAt: string | null;
  planState: 'waiting' | 'started' | 'blocked' | null;
  agentMs: number;
  error: string | null;
  stoppedBy: string | null;
  startedAt: string;
  activeAt: string;
  endedAt: string | null;
}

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
  // In the workspace's specs git (#1141): it has no pull request.
  local: boolean;
}

// What the team changed live in a prototype (#931), with what ronin answered to each.
export interface LiveAsks {
  n: number;
  asks: Array<{ author: string; text: string; reply: string | null }>;
}

// The checkout, as the conversation works on it (live-edit's checkout.ts
// and branch.ts, as its user), and the pull request.
export interface SpecOps {
  snapshot(): Promise<string>;
  changedPaths(from: string, to: string): Promise<string[]>;
  restore(tree: string, paths: string[]): Promise<void>;
  // The draft against the base: the spec folder's files.
  draft(tree: string, changedIn: Map<string, number>): Promise<SpecFile[]>;
  // The attachments of these messages, where the agent can read them.
  hand(messages: SpecMessage[]): Promise<Map<string, string>>;
  // A file of the spec's folder, '' when it isn't there.
  read(file: string): Promise<string>;
  // With the pull request open, a turn holds the branch and starts from
  // what's on GitHub.
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
  sync(): Promise<void>;
  // The folder's changes as a commit, pushed: its SHA, or null when nothing changed.
  publish(message: string, expected: string | null): Promise<string | null>;
  // What a reader who'll implement the spec finds in it; `earlier`, the
  // answers to the earlier reads.
  review(earlier: string[]): Promise<string>;
  // A prototype the agent asked for (#931), or a new version of prototype
  // `of`: on its way, or why not — another is still being made.
  prototype(input: { instruction: string; by: string; of?: number }): Promise<{ n: number } | { busy: number } | { unknown: number }>;
  // The prototypes that ended since the agent last heard, now told.
  untold(): Promise<SpecPrototype[]>;
  // The changes asked live to each prototype since the last answer (#931).
  untoldAsks(): Promise<LiveAsks[]>;
  // The last prototype that came out, for the pull request's description.
  lastPrototype(): Promise<SpecPrototype | null>;
  openPr(input: { title: string; body: string }): Promise<{ number: number; url: string }>;
  // The tracker's milestone once it's open (milestones.ts).
  announce?(pr: { number: number; url: string; decisions: string }): Promise<void>;
}

export interface SpecDaemonRequest {
  repo: string;
  session: string;
}

export type PrototypeStatus = 'queued' | 'running' | 'done' | 'failed';

export interface PrototypeShot {
  kind: 'antes' | 'despues';
  url: string;
  note?: string;
  viewport: 'desktop' | 'mobile';
}

// A prototype of the conversation: HTML and CSS since #931 (`html`, its
// last version); the earlier ones (#801), the app's images and its diff.
export interface SpecPrototype {
  n: number;
  version: number;
  html: string | null;
  fromN: number | null;
  instruction: string;
  requestedBy: string;
  status: PrototypeStatus;
  // For whoever asked, and for the team.
  message: string | null;
  summary: string | null;
  shots: PrototypeShot[];
  patch: string | null;
  patchUrl: string | null;
  error: string | null;
  told: boolean;
  createdAt: string;
  endedAt: string | null;
}

export interface NewSession {
  repo: string;
  issue: string;
  issueNumber: number | null;
  issueKey: string;
  workId: string | null;
  item: string;
  appName: string | null;
  requestedBy: string;
  branch: string;
  specDir: string;
  specRepo?: string | null;
}

export interface SessionPatch {
  status?: SpecStatus;
  outcome?: SpecOutcome;
  baseSha?: string;
  checkout?: string | null;
  pid?: number | null;
  agentSession?: string;
  files?: SpecFile[];
  prNumber?: number;
  prState?: PrState | null;
  prRequestedBy?: string | null;
  headSha?: string;
  agentMs?: number;
  error?: string | null;
  stoppedBy?: string;
  active?: boolean;
}

export interface ReadAnswer {
  text: string;
  suggestions: SpecSuggestion[];
  changed: SpecChange[];
  // Its questions (#1219), and how many it leaves for after them; only when it asks.
  questions?: SpecQuestion[];
  later?: number;
  // A turn's: nothing important is left to decide. The check's: the pull
  // request can open, and its title.
  ready?: boolean;
  title?: string;
  // A prototype someone asked for (#801): what it has to show.
  prototype?: { instruction: string; of?: number };
}

export interface IssueText {
  key: string;
  url: string | null;
  title: string;
  body: string;
  comments: Array<{ author: string | null; at: string; body: string }>;
}

export interface PrototypeWorkerRequest {
  repo: string;
  issueNumber: number;
  appName: string;
  instruction?: string;
  // The issue comments that asked for it, and what was asked from the
  // tablero (#446): each is answered.
  trigger: { commentIds: number[]; commands?: number[] };
}
