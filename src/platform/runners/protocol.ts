import { z } from 'zod';
import type { AgentStats, AgentStep } from '../integrations/contract/agent.js';
import type { LimitHint } from '../claude/claude-usage.js';
import type { ActionAnswer, ActionListing } from '../actions/loopback.js';
import type { AgentSetup } from '../agents/agent-setup/manifest.js';

// What a runner on another machine and the central node say to each other
// (#1340). The machine always calls: it opens every connection, and never
// reaches the database.
//   POST /api/runners/join    { code, protocol, machine } → { secret, name, workspace }
//   POST /api/runners/beat    { protocol, machine } → RunnerOrders
//   POST /api/runners/pause   { paused } → RunnerOrders
//   POST /api/runners/claim   { protocol } → { run: RemoteRun | null }
//   POST /api/runners/runs/<id>/events  { events } → { cancel }
//   POST /api/runners/runs/<id>/end     { outcome, files, tree, session } → {}
//   POST /api/runners/runs/<id>/calls   { id, name, input, tree } → {}
//   POST /api/runners/runs/<id>/calls/<call>  {} → { answer: ActionAnswer | null }
// All but the first with the machine's secret, as `Authorization: Bearer`.
// A run it no longer has answers 410: the machine stops it.

// Goes up when an old runner and a new central node no longer understand each other.
export const PROTOCOL = 4;

export const BEAT_MS = 15_000;
// Without a beat for this long, it's disconnected.
export const LOST_MS = 50_000;

// The agent's program, while it isn't ready there (#1381): it takes no run.
const programSchema = z.object({
  name: z.string().max(60),
  step: z.enum(['missing', 'installing', 'checking', 'failed']),
  got: z.number().min(0),
  bytes: z.number().min(0),
  elapsedMs: z.number().min(0),
  quietMs: z.number().min(0),
  why: z.string().max(300).nullable(),
  retryAt: z.iso.datetime().nullable(),
});

const updateSchema = z.object({
  state: z.enum(['going', 'failed']),
  reason: z.string().max(40),
  bytes: z.number().min(0),
  total: z.number().min(0),
  startedAt: z.iso.datetime(),
  retryAt: z.iso.datetime().nullable(),
});

export const machineSchema = z.object({
  cores: z.number().int().min(1).max(4096),
  // From 0 to 1.
  cpu: z.number().min(0).max(1),
  memUsedBytes: z.number().min(0),
  memTotalBytes: z.number().min(0),
  diskFreeBytes: z.number().min(0),
  program: programSchema.optional(),
  // The published version it runs, and whether it goes by itself to the
  // central node's (#1357); how that goes, while it's behind.
  version: z.string().max(40).optional(),
  follows: z.boolean().optional(),
  update: updateSchema.optional(),
});
export type MachineState = z.infer<typeof machineSchema>;

export const joinSchema = z.object({ code: z.string().max(100), protocol: z.number(), machine: machineSchema });
export const beatSchema = z.object({ protocol: z.number(), machine: machineSchema });
export const pauseSchema = z.object({ paused: z.boolean() });

export interface Joined {
  secret: string;
  name: string;
  workspace: string;
}

// What the central node wants of it now.
export interface RunnerOrders {
  name: string;
  workspace: string;
  slots: number;
  // Who paused it: 'dashboard', 'machine' or both.
  paused: Array<'dashboard' | 'machine'>;
  // Someone asked it to try again what failed: its agent's install (#1381), its update (#1357).
  install?: true;
  // The central node's published version, once it's settled on it (#1357).
  version?: string;
}

// How often a machine with a free slot asks for a run, and tells how one goes.
export const CLAIM_MS = 2_000;
export const EVENTS_MS = 1_500;

// Where the run's own directories go in its texts: each side has its own paths.
export const OUTPUT_MARK = '{{RONIN_OUTPUT}}';
export const CHECKOUT_MARK = '{{RONIN_CHECKOUT}}';
export const TOOLS_MARK = '{{RONIN_TOOLS}}';

// What a run may bring in or leave in its output directory, all together.
export const MAX_FILES_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 500;
// An agent's session, compressed: a longer one doesn't travel, and the run starts another.
export const MAX_SESSION_BYTES = 8 * 1024 * 1024;
// The files, the checkout and the session, a third more in base64, and the JSON around them.
export const MAX_END_BYTES = 70 * 1024 * 1024;
export const MAX_EVENTS_BYTES = 2 * 1024 * 1024;

// A file of the output directory, by its path in it: never out of it.
export const inside = (path: string): boolean =>
  path.length > 0 && path.length < 500 && !path.includes('\0') && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

const fileSchema = z.object({ path: z.string().refine(inside, 'ruta inválida'), data: z.string() });
export type RunFile = z.infer<typeof fileSchema>;

// What an agent's run is, without a credential: what the database keeps while it goes.
export interface RemoteLaunch {
  // ronin's id of the run, and its name in the logs.
  runId: string;
  label: string;
  repo: string;
  cloneUrl: string;
  sha: string;
  // What the agent would load from an untrusted checkout, taken out first.
  strip: string[];
  // The account it goes on, by its name in ronin.
  account: string;
  prompt: string;
  model?: string;
  effort?: string;
  subagents?: string;
  plugins: boolean;
  noTools: boolean;
  timeoutMs: number;
  files: RunFile[];
  // The repo's environment (`agent.setup`), which the machine prepares once.
  tools?: RemoteTools;
  // Only in a run with actions.
  work?: RemoteWork;
}

export interface RemoteTools {
  setup: AgentSetup;
  // Changes with what the setup depends on.
  key: string;
  baseSha: string;
  // How long preparing it may take.
  timeoutMs: number;
}

// A run with actions (#1340): it works in its checkout and asks for them,
// and the central node checks and does them. Nothing here lets the machine
// write to the repository.
export interface RemoteWork {
  // The checkout as it starts, on top of the launch's `sha`: with commits
  // GitHub doesn't have yet, or what a run that was cut left uncommitted.
  start: RunTree;
  // The agent's session to go on with, compressed, in base64. `fork`: on a copy.
  session?: { id: string; data: string; fork: boolean };
  // Whether the session it ends with comes back.
  keepSession: boolean;
  // Whose commits they are.
  author: { name: string; email: string } | null;
  actions: ActionListing[];
  // What its tests' services come from: the base branch, never the run's
  // checkout, and the manifest, when ronin keeps it.
  services: { baseSha: string; manifest: string | null };
}

// The run's checkout as it is, for the central node to have it the same:
// its commits since the one it started from and, on top, what isn't
// committed, in one bundle.
export interface RunTree {
  head: string;
  // Null: on no branch.
  branch: string | null;
  // base64.
  bundle: string;
}

export interface RemoteCall {
  // The machine's id for it: sent again, it's the same call.
  id: string;
  name: string;
  input: unknown;
  tree: RunTree;
}
export type CallAnswer = ActionAnswer;

// Opened when the run is handed over, for it alone; the machine keeps them in memory.
export interface RunCredentials {
  // To fetch the repo. `agentGithub`: what the agent reads GitHub with, only a read-only one.
  git: string;
  agentGithub?: string;
  claude: { token: string } | { gateway: { baseUrl: string; key: string; aliases?: { opus?: string; sonnet?: string; haiku?: string } } };
}

export type RemoteRun = RemoteLaunch & { id: string; credentials: RunCredentials };

export type RemoteEvent = { type: 'step'; step: AgentStep } | { type: 'stats'; stats: AgentStats } | { type: 'rate'; info: unknown };

// How it ended there. `unable`: it couldn't start (the clone, the agent), so it can run elsewhere.
export type RemoteOutcome =
  | { kind: 'succeeded'; output: string }
  | { kind: 'timed_out' | 'login' | 'failed'; output: string; message: string }
  | { kind: 'limit'; output: string; message: string; hint: LimitHint }
  // `stopped`: the machine was turned off, so it may take it later.
  | { kind: 'unable'; message: string; stopped?: boolean };

// How often a machine looks for the answer to an action.
export const ANSWER_MS = 500;

const treeSchema = z.object({
  head: z.string().regex(/^[0-9a-f]{40,64}$/),
  branch: z.string().min(1).max(300).nullable(),
  bundle: z.string(),
});
export const callSchema = z.object({ id: z.uuid(), name: z.string().min(1).max(100), input: z.unknown(), tree: treeSchema });

const text = (max: number) => z.string().transform((value) => value.slice(0, max));
const count = z.number().min(0).optional();
const usageWindow = z.object({ utilization: z.number(), resetsAt: z.string().max(40) }).optional();

const stepSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: text(4_000) }),
  z.object({ kind: z.literal('tool'), name: text(200), summary: text(4_000) }),
  z.object({ kind: z.literal('tool_error'), text: text(4_000) }),
]);
const statsSchema = z.object({
  sessionId: z.string().max(200).optional(),
  numTurns: count,
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count,
  cacheCreationTokens: count,
});

export const claimSchema = z.object({ protocol: z.number() });
export const eventsSchema = z.object({
  events: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('step'), step: stepSchema }),
        z.object({ type: z.literal('stats'), stats: statsSchema }),
        z.object({ type: z.literal('rate'), info: z.unknown() }),
      ]),
    )
    .max(500),
});

const said = { output: text(2_000_000), message: text(4_000) };
export const endSchema = z.object({
  outcome: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('succeeded'), output: said.output }),
    z.object({ kind: z.enum(['timed_out', 'login', 'failed']), ...said }),
    z.object({
      kind: z.literal('limit'),
      ...said,
      hint: z.object({
        window: z.enum(['five_hour', 'seven_day']).optional(),
        resetAt: z.iso.datetime().optional(),
        fiveHour: usageWindow,
        sevenDay: usageWindow,
      }),
    }),
    z.object({ kind: z.literal('unable'), message: said.message, stopped: z.boolean().optional() }),
  ]),
  files: z.array(fileSchema).max(MAX_FILES),
  tree: treeSchema.optional(),
  session: z.object({ id: z.uuid(), data: z.string() }).optional(),
});
export type RunEnd = { outcome: RemoteOutcome; files: RunFile[]; tree?: RunTree; session?: { id: string; data: string } };
