import { config, defaultAgentModel, defaultAgentEffort } from '../config/config.js';
import { activeRepo } from '../agents/repo-context.js';
import { accountName, type ClaudeWindow, type LimitReset } from './claude-usage.js';
import { claudeArgs, claudeEnv, spawnClaude, withClaudeConfig, type ClaudeArgsOptions } from '../integrations/claude/process.js';
import type { RunSink } from '../agents/run-record.js';
import type { AgentUser } from '../agents/agent-user.js';

// ronin's runner of `claude -p`, for the tasks of today's tick: the
// account of the active repo and ronin's own config. The run itself —
// spawning it, reading its stream, its usage and its limit — is the Claude
// integration's (integrations/claude/process.ts), shared with the Claude
// agent behind the contract (#501, S3), which takes this one's place.
export {
  AGENT_ENV_KEYS,
  ClaudeTokenMissingError,
  HEADLESS_DISALLOWED_TOOLS,
  limitHintOfNotice,
  resultStats,
  sealedAgentEnv,
  streamSteps,
} from '../integrations/claude/process.js';

// The account ran out of quota. `resetAt`: when it comes back, from the
// window that ran out (the 5-hour one or the week's) when that's known, or
// an hour from now when nothing said (`estimated`). Without either (a run
// on an API key), unknown. `gated`: claude didn't even start, because the
// quota registry already had the account out (platform/quotas/gate.ts,
// #508); without it, the run started and the limit cut it.
export class ClaudeUsageLimitError extends Error {
  readonly resetAt?: string;
  readonly window?: ClaudeWindow;
  readonly estimated?: true;
  readonly gated?: true;

  constructor(message: string, reset: Partial<LimitReset> & { gated?: boolean } = {}) {
    super(message);
    if (reset.resetAt) this.resetAt = reset.resetAt;
    if (reset.window) this.window = reset.window;
    if (reset.estimated) this.estimated = true;
    if (reset.gated) this.gated = true;
  }
}

// The run went past agentTaskTimeoutMs and was killed. Its own class so the
// run record can tell a timeout from any other failure (run-record.ts).
export class ClaudeTimeoutError extends Error {}

// GH_TOKEN is forwarded into the child process so that when the spawned
// session itself shells out to `gh` (opening its PR, pushing, editing the
// issue), it authenticates as the `ronin` account too — without this, those
// calls fall back to whatever `gh auth` session is ambient on the host,
// silently defeating the bot-identity work in github.ts.
//
// On top of claudeArgs's options: the model and effort of its task type
// (config.ts's agentModelFor/agentEffortFor), else the default ones.
// `sealedEnv` runs the agent with an environment built from scratch —
// AGENT_ENV_KEYS, its Claude account, GH_TOKEN and these variables — instead
// of ronin's own, which carries every secret of .env (#257). `runAs` runs it
// as the agent's user (agents/agent-user.ts), with a Claude config of its
// own for the run and the account's token (run-config.ts), never the
// account's directory.
export interface HeadlessRunOptions extends ClaudeArgsOptions {
  sealedEnv?: Record<string, string>;
  runAs?: AgentUser;
  // Told the pid of `claude` as soon as it starts: the actions server
  // answers only it and its descendants (actions/peer.ts).
  onSpawn?: (pid: number) => void;
}

// The arguments of every headless run; shared with scripts/fix-replay.ts so
// a replay runs on the same model and effort as the real task.
export function claudeHeadlessArgs(prompt: string, opts: HeadlessRunOptions = {}): string[] {
  return claudeArgs(prompt, { ...opts, model: opts.model ?? defaultAgentModel(), effort: opts.effort ?? defaultAgentEffort() });
}

// `sink`, when given, gets every step and the final totals as they stream
// (the run's record, run-record.ts). Every run also leaves its account's
// usage behind, from the rate_limit_event (claude-usage.ts).
export async function runClaudeHeadless(cwd: string, prompt: string, label: string, opts: HeadlessRunOptions = {}, sink?: RunSink): Promise<string> {
  const githubToken: Record<string, string> = config.githubToken ? { GH_TOKEN: config.githubToken } : {};
  const env = opts.sealedEnv
    ? claudeEnv(process.env, { ...githubToken, ...opts.sealedEnv }, true)
    : claudeEnv(process.env, { GH_TOKEN: config.githubToken }, false);
  // A repos.json entry's own claudeConfigDir wins over the global default —
  // lets each repo run under its own Claude account. It's still the account
  // the usage is kept under, whatever config the run gets.
  const claudeConfigDir = activeRepo().claudeConfigDir ?? config.claudeConfigDir;
  const account = accountName(claudeConfigDir ?? '');

  const outcome = await withClaudeConfig(account, claudeConfigDir, opts.runAs, env, label, (runEnv) =>
    spawnClaude({
      command: config.claudeCommand,
      cwd,
      args: claudeHeadlessArgs(prompt, opts),
      env: runEnv,
      claudeConfigDir: claudeConfigDir ?? '',
      label,
      timeoutMs: config.agentTaskTimeoutMs,
      ...(opts.runAs ? { runAs: opts.runAs } : {}),
      ...(opts.onSpawn ? { onSpawn: opts.onSpawn } : {}),
      ...(sink ? { sink } : {}),
    }),
  );

  if (outcome.kind === 'succeeded') return outcome.output;
  if (outcome.kind === 'timed_out') throw new ClaudeTimeoutError(outcome.message);
  if (outcome.kind === 'limit') throw new ClaudeUsageLimitError(outcome.message, outcome.reset);
  throw new Error(outcome.message);
}
