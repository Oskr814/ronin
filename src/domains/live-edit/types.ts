import type { AgentUser } from '@platform/agents/agent-user.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface LiveCheckout {
  dir: string;
  // The shared clone of the repo, root's.
  repo: string;
  user: AgentUser | null;
}

export interface LiveDaemonRequest {
  repo: string;
  prNumber: number;
  session: string;
  // A closed session whose kept changes this one takes up again.
  resumeFrom?: string;
}

export type LiveStatus = 'starting' | 'open' | 'finishing' | 'closed';

// 'empty': finished with nothing pending. 'kept': closed without finishing,
// its pending changes on a branch apart (`leftover`).
export type LiveOutcome = 'committed' | 'amended' | 'discarded' | 'empty' | 'kept' | 'failed' | 'lost';

export type CloseReason = 'idle' | 'closed' | 'lost';

export type LeftoverState = 'kept' | 'resumed' | 'applied' | 'discarded';

export type LiveRole = 'owner' | 'viewer';

// A pending change, as the dashboard's Archivos shows it.
export interface LiveFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  // The requests that touched it, by number.
  requests: number[];
}

export interface LiveSession {
  id: string;
  repo: string;
  prNumber: number;
  owner: string;
  status: LiveStatus;
  outcome: LiveOutcome | null;
  baseSha: string | null;
  headRef: string | null;
  appName: string | null;
  previewUrl: string | null;
  pid: number | null;
  files: LiveFile[];
  requests: number;
  costUsd: number;
  agentMs: number;
  commitSha: string | null;
  error: string | null;
  startedAt: string;
  activeAt: string;
  endedAt: string | null;
  // How the API reaches its process (0047): never shown to the dashboard.
  control: { port: number; token: string } | null;
  // What it left on a branch apart when it closed without finishing (0048).
  leftover: { branch: string; sha: string; state: LeftoverState } | null;
  closeReason: CloseReason | null;
  closedBy: string | null;
}

export interface LivePick {
  // What the person sees of it: its tag and text, and where it comes from when the page knows.
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

export type LiveRequestStatus = 'working' | 'done' | 'stopped' | 'failed' | 'undone';

export interface LiveRequest {
  n: number;
  text: string;
  pick: LivePick | null;
  status: LiveRequestStatus;
  steps: string[];
  reply: string | null;
  startedAt: string;
  endedAt: string | null;
}
