import type { Connection } from './common.js';

// The agent role (#501, §4): run a task in a worktree and say how it went.
// Claude; later, Codex.

export interface AgentCapabilities {
  // Runs sealed: no network or credentials beyond what ronin hands it (§9).
  sealed: boolean;
  // Asks ronin for actions (ronin-act) instead of holding tokens.
  actions: boolean;
  // Loads ronin's plugin (skills).
  plugins: boolean;
}

export interface AgentTask {
  // The run's id (runs), for its transcript and its logs.
  runId: string;
  prompt: string;
  // What the task needs: a connection without one of them throws
  // unsupported, and the core doesn't send it there (§4).
  needs?: Partial<Record<keyof AgentCapabilities, boolean>>;
  maxDurationMs?: number;
}

// Where it runs: a worktree of the project. Not ronin's workspace (§4).
export interface AgentWorkspace {
  path: string;
  env?: Record<string, string>;
}

export interface AgentResult {
  status: 'succeeded' | 'failed' | 'timed_out';
  // What it answered at the end (the JSON the skills return, as text).
  output: string;
  // Where the transcript is, for the dashboard; null if it has none.
  transcriptRef: string | null;
  costUsd: number | null;
  durationMs: number;
}

export interface QuotaView {
  exhausted: boolean;
  // How much of the window is used, 0 to 1, when the integration says.
  used: number | null;
  resetAt: Date | null;
}

export interface AgentIntegration extends Connection<AgentCapabilities> {
  // A run that ends badly is a result, not an error. Errors are for not
  // running at all: quota_exhausted (with resetAt), unauthorized, unsupported.
  run(task: AgentTask, workspace: AgentWorkspace): Promise<AgentResult>;
  // null when the integration can't tell (an API key without a plan).
  quota(): Promise<QuotaView | null>;
}
