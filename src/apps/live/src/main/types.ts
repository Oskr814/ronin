// What the chat reads from a live session (#752): the session's view, its requests and what's pointed at.

export interface Pick {
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

export interface Request {
  n: number;
  text: string;
  pick: Pick | null;
  // queued: a spec's prototype makes one change at a time (#931).
  status: 'queued' | 'working' | 'done' | 'stopped' | 'failed' | 'undone';
  steps: string[];
  reply: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface View {
  id: string;
  prNumber: number;
  owner: string;
  role: 'owner' | 'viewer';
  branch: string;
  base: string;
  head: string;
  lastCommit: { subject: string; author: string };
  status: 'open' | 'finishing' | 'closed';
  // The preview went, or the chat's process stopped.
  ended: { outcome: string; message?: string } | null;
  working: { n: number; step: string | null; steps: number; startedAt: string } | null;
  requests: Request[];
  notices: Array<{ at: string; kind: 'commit' | 'info'; text: string }>;
  files: Array<{ path: string; additions: number; deletions: number }>;
  costUsd: number;
  filesUrl: string | null;
  change: { one: string; the: string };
  // Someone else has changes not sent on the PR: only they ask for more.
  heldBy: string | null;
  // «Ajustar en vivo» a spec's prototype (#931): no PR, each change a version.
  proto?: { n: number; issue: string; version: number };
}
