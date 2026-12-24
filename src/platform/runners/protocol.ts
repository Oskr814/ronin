import { z } from 'zod';
import type { AgentStats, AgentStep } from '../integrations/contract/agent.js';
import type { LimitHint } from '../claude/claude-usage.js';

// What a runner on another machine and the central node say to each other
// (#1340). The machine always calls: it opens every connection, and never
// reaches the database.
//   POST /api/runners/join    { code, protocol, machine } → { secret, name, workspace }
//   POST /api/runners/beat    { protocol, machine } → RunnerOrders
//   POST /api/runners/pause   { paused } → RunnerOrders
//   POST /api/runners/claim   { protocol } → { run: RemoteRun | null }
//   POST /api/runners/runs/<id>/events  { events } → { cancel }
//   POST /api/runners/runs/<id>/end     { outcome, files } → {}
// All but the first with the machine's secret, as `Authorization: Bearer`.
// A run it no longer has answers 410: the machine stops it.

// Goes up when an old runner and a new central node no longer understand each other.
export const PROTOCOL = 2;

export const BEAT_MS = 15_000;
// Without a beat for this long, it's disconnected.
export const LOST_MS = 50_000;

export const machineSchema = z.object({
  cores: z.number().int().min(1).max(4096),
  // From 0 to 1.
  cpu: z.number().min(0).max(1),
  memUsedBytes: z.number().min(0),
  memTotalBytes: z.number().min(0),
  diskFreeBytes: z.number().min(0),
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
}

// How often a machine with a free slot asks for a run, and tells how one goes.
export const CLAIM_MS = 2_000;
export const EVENTS_MS = 1_500;

// Where the run's own directories go in its texts: each side has its own paths.
export const OUTPUT_MARK = '{{RONIN_OUTPUT}}';
export const CHECKOUT_MARK = '{{RONIN_CHECKOUT}}';

// What a run may bring in or leave in its output directory, all together.
export const MAX_FILES_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 500;
// base64 takes a third more, and the JSON around it.
export const MAX_END_BYTES = 30 * 1024 * 1024;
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
}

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
  | { kind: 'unable'; message: string };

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
    z.object({ kind: z.literal('unable'), message: said.message }),
  ]),
  files: z.array(fileSchema).max(MAX_FILES),
});
export type RunEnd = { outcome: RemoteOutcome; files: RunFile[] };
