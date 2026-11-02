import { spawn } from 'node:child_process';
import { config, defaultAgentModel, defaultAgentEffort } from '../config/config.js';
import { activeRepo } from '../agents/repo-context.js';
import { log } from '../logger.js';
import {
  accountName,
  rateLimitHint,
  usageWindowOf,
  recordRateLimit,
  recordUsageLimitHit,
  type ClaudeWindow,
  type LimitHint,
  type LimitReset,
} from './claude-usage.js';
import { claudeAccountToken } from './claude-tokens.js';
import { keepRunSessions, makeRunConfigDir, removeRunConfigDir } from './run-config.js';
import type { RunResult, RunSink, RunStep } from '../agents/run-record.js';
import type { AgentUser } from '../agents/agent-user.js';

const MAX_LOG_LINE = 2000;

// What `claude -p` says when the account's spend/usage cap stops it — a
// transient, expected condition (quota resets on its own) that must never
// be treated the same as a real bug in the agent's work. Callers use this
// to skip the task instead of blocking the issue — see tick.ts. The wording
// changes with the plan and the window: "usage limit", "monthly spend
// limit", "session limit · resets 6:10am" (a subscription's 5-hour window,
// #382), "weekly limit", "Claude AI usage limit reached|<epoch>". On an API
// key (#421): the workspace's "API usage limits", or "credit balance is too
// low".
//
// Only read where claude itself speaks (#508): a line of stdout that isn't
// stream-json, stderr, the error a failed `result` carries, and the
// assistant message claude makes up for an API error (model <synthetic>).
// Never the agent's own words: an agent that wrote about a "usage limit"
// and then failed for another reason didn't run out of quota. A
// rate_limit_event whose status is 'rejected' says it too, with the window.
const USAGE_LIMIT_PATTERN = /usage limit|spend limit|hit your [\w ]{0,20}limit|credit balance/i;

// The window a notice names, and the reset it gives when it gives one as a
// timestamp (the older "…limit reached|1760000000").
export function limitHintOfNotice(text: string): LimitHint {
  const window: ClaudeWindow | undefined = /session limit|5-hour/i.test(text)
    ? 'five_hour'
    : /weekly|week limit|opus limit/i.test(text)
      ? 'seven_day'
      : undefined;
  const epoch = /\|(\d{10})\b/.exec(text)?.[1];
  return { ...(window ? { window } : {}), ...(epoch ? { resetAt: new Date(Number(epoch) * 1000).toISOString() } : {}) };
}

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

// An assistant message claude made up itself — an API error, the usage
// limit among them — instead of one the model wrote.
function claudeSaid(event: any): boolean {
  return event.message?.model === '<synthetic>' || ['rate_limit', 'billing_error'].includes(event.error);
}

function textOf(event: any): string {
  return (event.message?.content ?? []).map((block: any) => (block.type === 'text' ? (block.text ?? '') : '')).join(' ');
}

// `--resume` of a session claude -p doesn't have (its account's projects/
// folder lost it, or, for a run as an agent's user, ronin didn't keep it:
// run-config.ts): the caller starts the run over instead.
const NO_SESSION_PATTERN = /No conversation found with session ID/;
export class ClaudeNoSessionError extends Error {}

// A run as an agent's user goes on its account's token (claude-tokens.ts),
// and the account has none: nothing to retry until someone sets it, so it
// blocks with what to do.
export class ClaudeTokenMissingError extends Error {}

// The run went past agentTaskTimeoutMs and was killed. Its own class so the
// run record can tell a timeout from any other failure (run-record.ts).
export class ClaudeTimeoutError extends Error {}

function truncate(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_LOG_LINE ? `${oneLine.slice(0, MAX_LOG_LINE)}… [truncated]` : oneLine;
}

// Renders a tool_use block the way a human skimming the log wants to see
// it — the part of the input that says what's actually being touched,
// not the full JSON args (e.g. a Write's whole file content).
function summarizeToolUse(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'Bash':
      return `$ ${truncate(String(input.command ?? ''))}`;
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return String(input.file_path ?? '');
    case 'Grep':
    case 'Glob':
      return truncate(String(input.pattern ?? ''));
    case 'Task':
    case 'Agent':
      return truncate(String(input.description ?? input.subagent_type ?? ''));
    case 'WebFetch':
    case 'WebSearch':
      return truncate(String(input.url ?? input.query ?? ''));
    default:
      return truncate(JSON.stringify(input));
  }
}

// Parses one `--output-format stream-json` event into the parts that tell a
// human what the agent is doing right now — tool calls (with a short summary
// of their input) and the assistant's own text turns. Session bookkeeping
// (system/init, hook events, rate-limit pings) and raw tool_result payloads
// (often full file contents or command output) are deliberately left out —
// they'd drown out the useful signal; a failed tool_result still gets a
// truncated step so errors aren't invisible.
export function streamSteps(event: any): RunStep[] {
  const steps: RunStep[] = [];
  if (event.type === 'assistant') {
    for (const block of event.message?.content ?? []) {
      if (block.type === 'text' && block.text?.trim()) {
        steps.push({ kind: 'text', text: truncate(block.text) });
      } else if (block.type === 'tool_use') {
        steps.push({ kind: 'tool', name: block.name, summary: summarizeToolUse(block.name, block.input ?? {}) });
      }
    }
  } else if (event.type === 'user') {
    for (const block of event.message?.content ?? []) {
      if (block.type === 'tool_result' && block.is_error) {
        const text = Array.isArray(block.content) ? block.content.map((c: any) => c.text ?? '').join(' ') : String(block.content ?? '');
        steps.push({ kind: 'tool_error', text: truncate(text) });
      }
    }
  }
  return steps;
}

function logStep(label: string, step: RunStep): void {
  if (step.kind === 'text') log.info(`[${label}] ${step.text}`);
  else if (step.kind === 'tool') log.info(`[${label}] → ${step.name}: ${step.summary}`);
  else log.error(`[${label}] tool error: ${step.text}`);
}

// The run's totals, from its final `result` event.
export function resultStats(event: any): RunResult {
  const usage = event.usage ?? {};
  const stats: RunResult = {};
  if (typeof event.session_id === 'string') stats.sessionId = event.session_id;
  if (typeof event.total_cost_usd === 'number') stats.costUsd = event.total_cost_usd;
  if (typeof event.num_turns === 'number') stats.numTurns = event.num_turns;
  if (typeof usage.input_tokens === 'number') stats.inputTokens = usage.input_tokens;
  if (typeof usage.output_tokens === 'number') stats.outputTokens = usage.output_tokens;
  if (typeof usage.cache_read_input_tokens === 'number') stats.cacheReadTokens = usage.cache_read_input_tokens;
  if (typeof usage.cache_creation_input_tokens === 'number') stats.cacheCreationTokens = usage.cache_creation_input_tokens;
  return stats;
}

// Buffers partial chunks into complete lines: stream-json emits one JSON
// object per line, but a `data` event has no relation to line boundaries,
// so a chunk can split (or straddle) a JSON object across two callbacks.
function makeLineBuffer(onLine: (line: string) => void): (chunk: Buffer) => void {
  let buffer = '';
  return (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) onLine(line);
  };
}

// bypassPermissions is an explicit, deliberate choice (docs/DESIGN.md §7.1),
// not a default — there is nobody to answer a permission prompt in a
// headless run. The worktree is the only containment: this must never be
// called with `cwd` pointing at the main checkout.
//
// GH_TOKEN is forwarded into the child process so that when the spawned
// session itself shells out to `gh` (opening its PR, pushing, editing the
// issue), it authenticates as the `ronin` account too — without this, those
// calls fall back to whatever `gh auth` session is ambient on the host,
// silently defeating the bot-identity work in github.ts.
//
// Streamed line-by-line into the logger (instead of execFile buffering the
// whole run and returning it only at the end) — a task can run up to
// agentTaskTimeoutMs (30min default), and until this the log went dark for
// that entire window with nothing to show it was still alive. stream-json
// (vs the default "text" format) is what makes that streaming show tool
// calls and intermediate reasoning instead of just the final answer.
// What a single run may set on top of the defaults: the model and effort of
// its task type (config.ts's agentModelFor/agentEffortFor), a file with
// the subagents it may launch (`--agents`, the external review's workers),
// and the MCP servers it gets (`--mcp-config`, exploration's browsers) — only
// those: --strict-mcp-config, on every run, keeps out whatever MCP servers
// the account has (its claude.ai connectors among them, whose instructions
// a review once found in its tool output), which a headless task has no
// business reaching.
// `noTools` leaves the run without any tool, MCP servers included: a plain
// call to the model, like the exploration's commit subject
// (domains/explorations/pr.ts).
// `pluginDir` loads ronin's skills (`--plugin-dir`, as `ronin:<skill>`) and
// leaves out the product repo's .claude/ settings, hooks and skills
// (`--setting-sources user`); its CLAUDE.md still loads. `sealedEnv` runs
// the agent with an environment built from scratch — AGENT_ENV_KEYS, its
// Claude account, GH_TOKEN and these variables — instead of ronin's own,
// which carries every secret of .env (#257). `runAs` runs it as the agent's
// user (agents/agent-user.ts), with a Claude config of its own for the run
// and the account's token (run-config.ts), never the account's directory.
export interface HeadlessRunOptions {
  model?: string;
  effort?: string;
  agentsFile?: string;
  mcpConfigFile?: string;
  noTools?: boolean;
  pluginDir?: string;
  sealedEnv?: Record<string, string>;
  runAs?: AgentUser;
  // Told the pid of `claude` as soon as it starts: the actions server
  // answers only it and its descendants (actions/peer.ts).
  onSpawn?: (pid: number) => void;
  // The API fallback (#421, api-fallback.ts): the run goes on this Anthropic
  // Console key instead of the account's subscription, spends at most
  // `maxBudgetUsd`, and with `resume` goes on in that session — `prompt`
  // is then the next message in it.
  apiKey?: string;
  maxBudgetUsd?: number;
  resume?: string;
}

// What a sealed run keeps of ronin's environment: what the tools an agent
// runs need (git, gh, pnpm, playwright), none of ronin's secrets. Not
// Docker's: the services its tests need go through ronin's actions.
export const AGENT_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'TZ',
  'IS_SANDBOX',
  'DISABLE_AUTOUPDATER',
  'PLAYWRIGHT_BROWSERS_PATH',
];

export function sealedAgentEnv(base: NodeJS.ProcessEnv, vars: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENT_ENV_KEYS) if (base[key] !== undefined) env[key] = base[key];
  return { ...env, ...vars };
}

// Tools that schedule work for later. In `claude -p` a pending wakeup keeps
// the process alive until it fires: an agent that set one as a fallback
// while waiting for its subagent sat 18 minutes after it was done, holding
// its run, its handler and the runner's drain (contoso#517).
export const HEADLESS_DISALLOWED_TOOLS = ['ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger'];

// The arguments of every headless run; shared with scripts/fix-replay.ts so
// a replay runs on the same model and effort as the real task.
export function claudeHeadlessArgs(prompt: string, opts: HeadlessRunOptions = {}): string[] {
  const model = opts.model ?? defaultAgentModel();
  const effort = opts.effort ?? defaultAgentEffort();
  return [
    '-p',
    prompt,
    '--permission-mode',
    'bypassPermissions',
    '--output-format',
    'stream-json',
    '--verbose',
    ...(opts.resume ? ['--resume', opts.resume] : []),
    ...(model ? ['--model', model] : []),
    ...(opts.maxBudgetUsd !== undefined ? ['--max-budget-usd', String(opts.maxBudgetUsd)] : []),
    ...(effort ? ['--effort', effort] : []),
    ...(opts.agentsFile ? ['--agents', opts.agentsFile] : []),
    ...(opts.mcpConfigFile ? ['--mcp-config', opts.mcpConfigFile] : []),
    '--strict-mcp-config',
    ...(opts.noTools ? ['--tools', ''] : ['--disallowedTools', ...HEADLESS_DISALLOWED_TOOLS]),
    ...(opts.pluginDir ? ['--plugin-dir', opts.pluginDir] : []),
    ...(opts.pluginDir ? ['--setting-sources', 'user'] : []),
  ];
}

// `sink`, when given, gets every step and the final totals as they stream
// (the run's record, run-record.ts). Every run also leaves its account's
// usage behind, from the rate_limit_event (claude-usage.ts).
export async function runClaudeHeadless(cwd: string, prompt: string, label: string, opts: HeadlessRunOptions = {}, sink?: RunSink): Promise<string> {
  const env: NodeJS.ProcessEnv = opts.sealedEnv
    ? sealedAgentEnv(process.env, { ...(config.githubToken ? { GH_TOKEN: config.githubToken } : {}), ...opts.sealedEnv })
    : { ...process.env, GH_TOKEN: config.githubToken };
  // ronin's own NODE_ENV (production in the image) would make the agent's
  // `pnpm install` in the product repo skip its devDependencies.
  delete env.NODE_ENV;
  // The key wins over the account's login in claude -p: only the run that
  // asks for it gets one, never one from ronin's own environment.
  delete env.ANTHROPIC_API_KEY;
  if (opts.apiKey) env.ANTHROPIC_API_KEY = opts.apiKey;
  // A repos.json entry's own claudeConfigDir wins over the global default —
  // lets each repo run under its own Claude account (docs/superpowers/specs/
  // 2026-08-19-multi-repo-pat-auth-design.md §2). It's still the account
  // the usage is kept under, whatever config the run gets.
  const claudeConfigDir = activeRepo().claudeConfigDir ?? config.claudeConfigDir;
  const account = accountName(claudeConfigDir ?? '');
  // As root, the account's own directory, with its `claude login`. As an
  // agent's user, an empty one for the run, and the account's token — or
  // the API key of the fallback, which needs none.
  let runDir: string | null = null;
  if (opts.runAs) {
    const token = opts.apiKey ? null : await claudeAccountToken(account);
    if (!opts.apiKey && !token) {
      throw new ClaudeTokenMissingError(
        `La cuenta de Claude «${account}» no tiene token. Corre \`docker compose exec ronin claude setup-token\` y pega el token en Ajustes → Cuentas de Claude.`,
      );
    }
    runDir = await makeRunConfigDir(opts.runAs, account, opts.resume);
    env.CLAUDE_CONFIG_DIR = runDir;
    if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
  } else if (claudeConfigDir) env.CLAUDE_CONFIG_DIR = claudeConfigDir;

  try {
    return await spawnClaude(cwd, prompt, label, opts, env, claudeConfigDir, sink);
  } finally {
    // Success, failure, timeout: its session is kept and the rest goes.
    if (runDir) {
      await keepRunSessions(runDir, account).catch((error) => log.error(`[${label}] no se pudo guardar la sesión de la corrida`, error));
      await removeRunConfigDir(runDir).catch((error) => log.error(`[${label}] no se pudo borrar la configuración de la corrida`, error));
    }
  }
}

function spawnClaude(
  cwd: string,
  prompt: string,
  label: string,
  opts: HeadlessRunOptions,
  env: NodeJS.ProcessEnv,
  claudeConfigDir: string | undefined,
  sink?: RunSink,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      config.claudeCommand,
      claudeHeadlessArgs(prompt, opts),
      // stdin explicitly closed ('ignore'): an unset stdio here defaults to
      // an open, never-written pipe, which makes `claude -p` wait ~3s for
      // input before warning and proceeding without it on every single run.
      { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], ...(opts.runAs ? { uid: opts.runAs.uid, gid: opts.runAs.gid } : {}) },
    );

    if (child.pid !== undefined) opts.onSpawn?.(child.pid);
    let finalResult = '';
    // The last thing it said: when claude exits without a word on stderr (an
    // API error, a message the model's safeguards flagged), that's why.
    let lastSaid = '';
    let stderr = '';
    let timedOut = false;
    let usageLimitHit = false;
    // What the run knows of the limit it hit, and of the account's windows.
    let limitHint: LimitHint = {};
    const noteLimit = (hint: LimitHint) => {
      usageLimitHit = true;
      limitHint = { ...limitHint, ...hint };
    };
    let noSession = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, config.agentTaskTimeoutMs);

    const handleStdoutLine = (line: string) => {
      if (NO_SESSION_PATTERN.test(line)) noSession = true;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        // claude's own notice, printed bare.
        if (USAGE_LIMIT_PATTERN.test(line)) noteLimit(limitHintOfNotice(line));
        log.info(`[${label}] ${line}`); // non-JSON stray output — surface it as-is rather than drop it
        return;
      }
      if (event.type === 'assistant' && claudeSaid(event)) {
        const text = textOf(event);
        if (event.error === 'rate_limit' || USAGE_LIMIT_PATTERN.test(text)) noteLimit(limitHintOfNotice(text));
      }

      if (event.type === 'result') {
        finalResult = String(event.result ?? '');
        sink?.result(resultStats(event));
        if (event.is_error && USAGE_LIMIT_PATTERN.test(finalResult)) noteLimit(limitHintOfNotice(finalResult));
        // --max-budget-usd ran out: like a spent quota, the run waits.
        if (event.subtype === 'error_max_budget_usd') usageLimitHit = true;
      } else if (event.type === 'rate_limit_event') {
        if (!opts.apiKey) {
          void recordRateLimit(claudeConfigDir ?? '', event.rate_limit_info);
          // Its windows, for when the run hits the limit later on.
          const windows = event.rate_limit_info?.unifiedWindows ?? {};
          const fiveHour = usageWindowOf(windows.five_hour);
          const sevenDay = usageWindowOf(windows.seven_day);
          limitHint = { ...limitHint, ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
        }

        const rejected = rateLimitHint(event.rate_limit_info);
        if (rejected) noteLimit(rejected);
      } else if (event.type === 'system' && event.subtype === 'init') {
        // Known from the start, not only from the result: a run the quota
        // cuts may never get one.
        if (typeof event.session_id === 'string') sink?.result({ sessionId: event.session_id });
      } else {
        for (const step of streamSteps(event)) {
          if (step.kind === 'text') lastSaid = step.text;
          logStep(label, step);
          sink?.step(step);
        }
      }
    };
    const handleStderrLine = (line: string) => {
      if (USAGE_LIMIT_PATTERN.test(line)) noteLimit(limitHintOfNotice(line));
      if (NO_SESSION_PATTERN.test(line)) noSession = true;
      stderr += `${line}\n`;
      log.info(`[${label}] ${line}`);
    };

    child.stdout.on('data', makeLineBuffer(handleStdoutLine));
    child.stderr.on('data', makeLineBuffer(handleStderrLine));

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(finalResult);
      else if (timedOut) reject(new ClaudeTimeoutError(`${config.claudeCommand} timed out after ${config.agentTaskTimeoutMs}ms`));
      else if (usageLimitHit) {
        const message = `${config.claudeCommand} hit its usage/spend limit`;
        if (opts.apiKey) reject(new ClaudeUsageLimitError(message));
        else void recordUsageLimitHit(claudeConfigDir ?? '', limitHint).then((reset) => reject(new ClaudeUsageLimitError(message, reset)));
      } else if (noSession) reject(new ClaudeNoSessionError(`${config.claudeCommand} no tiene la sesión ${opts.resume}`));
      else reject(new Error(`${config.claudeCommand} exited with code ${code}: ${(stderr.trim() ? stderr : finalResult || lastSaid).slice(-2000)}`));
    });
  });
}
