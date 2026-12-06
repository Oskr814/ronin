import type { Connection, QuotaView } from './common.js';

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

// What a run said along the way, for its record (agents/run-record.ts):
// its own words, a tool it called, a tool that failed.
export type AgentStep = { kind: 'text'; text: string } | { kind: 'tool'; name: string; summary: string } | { kind: 'tool_error'; text: string };

// A run's totals, as the agent tells them while it runs.
export interface AgentStats {
  sessionId?: string;
  costUsd?: number;
  numTurns?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface AgentTask {
  // The run's id (runs), for its transcript and its logs.
  runId: string;
  prompt: string;
  // What the task needs: a connection without one of them throws
  // unsupported, and the core doesn't send it there (§4).
  needs?: Partial<Record<keyof AgentCapabilities, boolean>>;
  maxDurationMs?: number;
  // What the run may set, each optional. An agent that has no such thing
  // runs without it: they shape the run, they don't decide whether it runs.
  model?: string;
  effort?: string;
  // 'none': a plain call to the model, without any tool (a commit subject).
  tools?: 'all' | 'none';
  // Files the run reads: the subagents it may launch, and the MCP servers
  // it gets, only those.
  subagentsFile?: string;
  mcpConfigFile?: string;
  // ronin's skills, with needs.plugins.
  pluginDir?: string;
  // How the logs name the run.
  label?: string;
  // A conversation's run (#841): the agent's session to go on with, if any,
  // and the directory that keeps it from one run to the next. The session
  // the run ends with comes back in the totals (sessionId). `fork`: it goes
  // on from a copy, and the session resumed stays as it was.
  session?: { resume?: string; fork?: boolean; dir: string };
  // Every step and the totals, as they stream.
  onStep?: (step: AgentStep) => void;
  onStats?: (stats: AgentStats) => void;
}

// Where it runs: a worktree of the project. Not ronin's workspace (§4).
// With the capability `sealed`, the run gets only `env` on top of the
// little it needs of ronin's environment (PATH, HOME, the locale), none of
// its secrets.
export interface AgentWorkspace {
  path: string;
  env?: Record<string, string>;
  // The user it runs as (agents/agent-user.ts): its ids, and a config of
  // its own for the run. Without it, as ronin's.
  runAs?: { name: string; uid: number; gid: number; home: string };
  // Told the agent's pid as soon as it starts (the actions server answers
  // only it and its descendants).
  onSpawn?: (pid: number) => void;
}

export interface AgentResult {
  status: 'succeeded' | 'failed' | 'timed_out';
  // What it answered at the end (the JSON the skills return, as text).
  output: string;
  // Why it failed or was stopped, in the agent's words, when it says.
  error?: string;
  // Where the transcript is, for the dashboard; null if it has none.
  transcriptRef: string | null;
  costUsd: number | null;
  durationMs: number;
}

export interface AgentIntegration extends Connection<AgentCapabilities> {
  // A run that ends badly is a result, not an error. Errors are for not
  // running at all: quota_exhausted (with resetAt), unauthorized, unsupported.
  // A run the quota cut halfway is quota_exhausted too: the work wasn't done,
  // and it waits for the reset like one that never started.
  run(task: AgentTask, workspace: AgentWorkspace): Promise<AgentResult>;
  // null when the integration can't tell (an API key without a plan).
  quota(): Promise<QuotaView | null>;
}
