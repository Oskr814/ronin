import type { RemoteEvent, RemoteLaunch, RunEnd } from '@platform/runners/protocol.js';
import type { Connection, QuotaView } from './common.js';

// The agent role (#501, §4): run a task in a worktree and say how it went,
// or hold a conversation in one (LiveAgent). Claude and Codex (#921): the
// core never asks which one it is, only what it can do.

export interface AgentCapabilities {
  // Runs sealed: no network or credentials beyond what ronin hands it (§9).
  sealed: boolean;
  // Asks ronin for actions (ronin-act) instead of holding tokens.
  actions: boolean;
  // Loads ronin's plugin (skills).
  plugins: boolean;
  // Launches the subagents a task defines (subagentsFile).
  subagents: boolean;
}

// What a run said along the way, for its record (agents/run-record.ts):
// its own words, a tool it called, a tool that failed.
export type AgentStep = { kind: 'text'; text: string } | { kind: 'tool'; name: string; summary: string } | { kind: 'tool_error'; text: string };

// A run's totals, as the agent tells them while it runs.
export interface AgentStats {
  sessionId?: string;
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
  // A call aside from any run (a commit subject, #994): a login it finds
  // lost isn't recorded on the account, which other runs may still use. It
  // fails unauthorized, without a time to try again, and its caller goes on.
  aside?: boolean;
  // Files the run reads, in ronin's own formats, which each agent
  // translates to its own: the subagents it may launch (AgentSubagents), and
  // the MCP servers it gets, only those (AgentMcpConfig).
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

// The subagents a task may launch, by name (subagentsFile): what each one
// is for, its instructions, and optionally its model. `tools` names what
// it needs (Read, Grep, Glob, Bash): an agent that can't narrow a
// subagent's tools gives it its own.
export type AgentSubagents = Record<string, { description: string; prompt: string; tools?: string[]; model?: string }>;

// The MCP servers a task gets (mcpConfigFile): each started as a command.
export interface AgentMcpConfig {
  mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>;
}

// A user a run goes as (agents/agent-user.ts): its ids and its home.
export interface AgentRunUser {
  name: string;
  uid: number;
  gid: number;
  home: string;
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
  runAs?: AgentRunUser;
  // Told the agent's pid as soon as it starts (the actions server answers
  // only it and its descendants).
  onSpawn?: (pid: number) => void;
  // Runs it on another machine (#1340), when one takes it; null, here. An
  // agent that can't run elsewhere leaves it alone.
  remote?: AgentRemote;
  // Aborted when a person cancels the run (#1192): the agent stops, and it ends as `failed`.
  signal?: AbortSignal;
}

// What the agent says of its run; the rest (the repo, its files) is whoever's sends it.
export type AgentLaunch = Pick<RemoteLaunch, 'account' | 'prompt' | 'model' | 'effort' | 'subagents' | 'plugins' | 'noTools' | 'timeoutMs'> &
  Pick<AgentTask, 'session'>;
export type AgentRemote = (launch: AgentLaunch, onEvent: (event: RemoteEvent) => void | Promise<void>) => Promise<RunEnd['outcome'] | null>;

export interface AgentResult {
  status: 'succeeded' | 'failed' | 'timed_out';
  // What it answered at the end (the JSON the skills return, as text).
  output: string;
  // Why it failed or was stopped, in the agent's words, when it says.
  error?: string;
  // Where the transcript is, for the dashboard; null if it has none.
  transcriptRef: string | null;
  durationMs: number;
}

// What a conversation's agent may do in its checkout (LiveAgent): read it,
// or also change its files. Never anything else, unless `commands` names
// the only commands it may run (`ronin-act`).
export type LiveAccess = 'read' | 'edit';

export interface LiveAgentOptions {
  cwd: string;
  // The user it runs as (agents/agent-user.ts); null, as ronin's.
  user: AgentRunUser | null;
  model?: string;
  effort?: string;
  // ronin's skills.
  pluginDir: string;
  label: string;
  access: LiveAccess;
  // The agent's session to go on with, from an earlier process.
  resume?: string;
  // On a copy of it: the session itself stays as it was.
  fork?: boolean;
  // Also what it says and thinks between steps, as steps (a spec's
  // conversation shows it while it answers, #772).
  textSteps?: boolean;
  // Its text as it comes, to TurnHooks.onText (#931).
  partialText?: boolean;
  // A directory of its own that outlives the process, where the agent keeps
  // its sessions: without it, an empty one for the process, deleted when
  // it ends, and nothing to resume.
  configDir?: string;
  // The only commands it may run, by their first word (`ronin-act`):
  // anything else is refused. Without them, it runs no command.
  commands?: string[];
  // Also search the web and read a page of it: the chat in Preguntar.
  web?: boolean;
  // More of its environment, like the actions' URL and credential.
  env?: Record<string, string>;
  // Its pid, as soon as it starts: the actions server answers only it.
  onSpawn?: (pid: number) => void;
}

export interface TurnResult {
  ok: boolean;
  reply: string;
  durationMs: number;
  interrupted: boolean;
  // Messages told during the turn (tell) that it ended without reading: the
  // agent answers them in a turn of its own, which follow() waits for (#931).
  unheard?: number;
  // The tokens of the session's context after the turn, and the most its
  // model takes (null when the agent doesn't say), when the agent says them.
  context?: { used: number; window: number | null };
}

// What else a turn says as it goes (#931).
export interface TurnHooks {
  // The text of the turn so far, all of it: a new message (after a step)
  // goes after what it said before.
  onText?: (text: string) => void;
  // The messages told so far reached it, between two steps.
  onHeard?: () => void;
}

// A conversation's agent (#752, #772): one process that takes each message
// as a turn, so the second doesn't pay for starting it and reading the code
// again. Sealed, as the checkout's user, with ronin's skills.
export interface LiveAgent {
  // The agent's own session id, once it says it: what a later process resumes.
  readonly sessionId: string | null;
  readonly busy: boolean;
  // Resolves once the process is up.
  start(): Promise<void>;
  // One request: resolves when the agent answers it (or is stopped). Each
  // step in the words the chat shows; `onEdit`, each file it changes,
  // relative to the checkout.
  ask(text: string, onStep: (line: string) => void, onEdit?: (path: string) => void, hooks?: TurnHooks): Promise<TurnResult>;
  // A message for the turn under way, which reaches it between two steps:
  // false when no turn is going on, or the agent can't (#931).
  tell?(text: string): boolean;
  // The turn the agent opens on its own for what it didn't read in the last
  // one (TurnResult.unheard): resolves when it ends.
  follow?(onStep: (line: string) => void, onEdit?: (path: string) => void, hooks?: TurnHooks): Promise<TurnResult>;
  // Stops the request going on; the session goes on.
  interrupt(): void;
  // Its session goes on with a summary of what came before (#1079): a turn
  // of its own, between two others. Only an agent that can (compacts).
  compact?(): Promise<TurnResult>;
  stop(): Promise<void>;
  onExit(listener: (why: string) => void): void;
}

// A model the account has (#1019), in ronin's words whatever the agent
// says: what goes to the agent to run it (`model` of a task), its name
// today, whether it's the one the agent runs without being told, whether
// it's an older one (shown apart), and the efforts it takes, with the one
// it runs without being told, when the agent says.
export interface AgentModel {
  value: string;
  name: string;
  default?: boolean;
  older?: boolean;
  efforts: string[];
  defaultEffort?: string;
  // Who serves it, when a gateway in front of the models says (#1302):
  // 'anthropic', 'openai', 'gemini'… Absent: the agent's own provider.
  provider?: string;
}

export interface AgentIntegration extends Connection<AgentCapabilities> {
  // Which agent it is ('claude', 'codex'): for the quota's resource, the
  // directory a conversation keeps its sessions in and the logs. Never to
  // decide what the core does.
  readonly kind: string;
  // What the agent loads on its own from a checkout (its instructions, its
  // settings): taken out of a checkout whose author isn't trusted.
  readonly projectFiles: readonly string[];
  // Its conversations' agent can compact its session (LiveAgent.compact).
  readonly compacts?: boolean;
  // A run that ends badly is a result, not an error. Errors are for not
  // running at all: quota_exhausted (with resetAt), unauthorized, unsupported.
  // A run the quota cut halfway is quota_exhausted too: the work wasn't done,
  // and it waits for the reset like one that never started.
  run(task: AgentTask, workspace: AgentWorkspace): Promise<AgentResult>;
  // null when the integration can't tell (an API key without a plan).
  quota(): Promise<QuotaView | null>;
  // The models the account has, as the agent tells them, without spending
  // its quota. Throws unauthorized when it can't sign in, unsupported when
  // the agent doesn't answer.
  models(): Promise<AgentModel[]>;
  // A conversation's agent, not started yet.
  live(opts: LiveAgentOptions): LiveAgent;
  // Whether a session from an earlier run is still there to resume, in the
  // directory the conversation keeps (configDir, session.dir) or the
  // account's own.
  sessionKept(id: string, dir: string): Promise<boolean>;
}
