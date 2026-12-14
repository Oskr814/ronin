import { spawn } from 'node:child_process';
import { log } from '@platform/logger.js';
import {
  limitResetOf,
  rateLimitHint,
  recordRateLimit,
  recordUsageLimitHit,
  usageWindowOf,
  type ClaudeWindow,
  type LimitHint,
  type LimitReset,
} from '@platform/claude/claude-usage.js';
import { claudeAccountToken } from '@platform/claude/claude-tokens.js';
import { keptConfigDir, makeRunConfigDir, removeRunConfigDir } from '@platform/claude/run-config.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { sealedAgentEnv } from '@platform/agents/sealed-env.js';
import type { RunResult, RunSink, RunStep } from '@platform/agents/run-record.js';

// One `claude -p` run, start to end (#501, S3), for the Claude agent (agent.ts).
// Everything comes in explicit — the command, the account, the environment,
// the timeout —, nothing from ronin's config or the active repo, and the run
// ends in an outcome instead of an error: each caller says it its own way.

export { AGENT_ENV_KEYS, sealedAgentEnv } from '@platform/agents/sealed-env.js';

const MAX_LOG_LINE = 2000;

// What `claude -p` says when the account's spend/usage cap stops it — a
// transient, expected condition (quota resets on its own) that must never
// be treated the same as a real bug in the agent's work. Callers use this
// to skip the task instead of blocking the issue. The wording
// changes with the plan and the window: "usage limit", "monthly spend
// limit", "session limit · resets 6:10am" (a subscription's 5-hour window,
// #382), "weekly limit", "Claude AI usage limit reached|<epoch>".
//
// Only read where claude itself speaks (#508): a line of stdout that isn't
// stream-json, stderr, the error a failed `result` carries, and the
// assistant message claude makes up for an API error (model <synthetic>).
// Never the agent's own words: an agent that wrote about a "usage limit"
// and then failed for another reason didn't run out of quota. A
// rate_limit_event whose status is 'rejected' says it too, with the window.
export const USAGE_LIMIT_PATTERN = /usage limit|spend limit|hit your [\w ]{0,20}limit/i;

// What claude says when the account's login no longer works (#921): "Invalid
// API key · Please run /login", "OAuth token has expired", "OAuth token
// revoked", "Failed to authenticate". Read in the same places as the limit.
export const LOGIN_LOST_PATTERN = /invalid api key|please run \/login|oauth token (has expired|revoked|expired)|failed to authenticate|authentication_error/i;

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

// An assistant message claude made up itself — an API error, the usage
// limit among them — instead of one the model wrote.
function claudeSaid(event: any): boolean {
  return event.message?.model === '<synthetic>' || ['rate_limit', 'billing_error'].includes(event.error);
}

// The limit a stream event says the account hit: claude's own message, or
// a result that failed on it. Null for any other event.
export function eventLimit(event: any): LimitHint | null {
  if (event?.type === 'assistant' && claudeSaid(event)) {
    const text = textOf(event);
    return event.error === 'rate_limit' || USAGE_LIMIT_PATTERN.test(text) ? limitHintOfNotice(text) : null;
  }
  if (event?.type === 'result' && event.is_error) {
    const text = String(event.result ?? '');
    return USAGE_LIMIT_PATTERN.test(text) ? limitHintOfNotice(text) : null;
  }

  return null;
}

function textOf(event: any): string {
  return (event.message?.content ?? []).map((block: any) => (block.type === 'text' ? (block.text ?? '') : '')).join(' ');
}

// A run as an agent's user goes on its account's token (claude-tokens.ts),
// and the account has none: nothing to retry until someone sets it, so it
// blocks with what to do.
export class ClaudeTokenMissingError extends Error {}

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

// Tools that schedule work for later. In `claude -p` a pending wakeup keeps
// the process alive until it fires: an agent that set one as a fallback
// while waiting for its subagent sat 18 minutes after it was done, holding
// its run, its handler and the runner's drain (contoso#517).
export const HEADLESS_DISALLOWED_TOOLS = ['ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger'];

// What a run may set on top of the defaults: the model and effort, a file
// with the subagents it may launch (`--agents`), and the MCP servers it gets
// (`--mcp-config`) — only those: --strict-mcp-config, on every run, keeps
// out whatever MCP servers the account has (its claude.ai connectors among
// them, whose instructions a review once found in its tool output), which a
// headless task has no business reaching. `noTools` leaves the run without
// any tool, MCP servers included: a plain call to the model. `pluginDir`
// loads ronin's skills (`--plugin-dir`, as `ronin:<skill>`) and leaves out
// the product repo's .claude/ settings, hooks and skills (`--setting-sources
// user`); its CLAUDE.md still loads.
export interface ClaudeArgsOptions {
  model?: string;
  effort?: string;
  agentsFile?: string;
  mcpConfigFile?: string;
  noTools?: boolean;
  pluginDir?: string;
  // The agent's session to go on with (#841).
  resume?: string;
  // On a copy of it, with a new id: the session resumed stays as it was.
  fork?: boolean;
}

// bypassPermissions is an explicit, deliberate choice (docs/DESIGN.md §7.1),
// not a default — there is nobody to answer a permission prompt in a
// headless run. The worktree is the only containment: never run it with the
// main checkout as its cwd. stream-json (vs the default "text" format) is
// what lets the run show its tool calls as they happen.
export function claudeArgs(prompt: string, opts: ClaudeArgsOptions = {}): string[] {
  return [
    '-p',
    prompt,
    '--permission-mode',
    'bypassPermissions',
    '--output-format',
    'stream-json',
    '--verbose',
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...(opts.agentsFile ? ['--agents', opts.agentsFile] : []),
    ...(opts.mcpConfigFile ? ['--mcp-config', opts.mcpConfigFile] : []),
    '--strict-mcp-config',
    ...(opts.noTools ? ['--tools', ''] : ['--disallowedTools', ...HEADLESS_DISALLOWED_TOOLS]),
    ...(opts.pluginDir ? ['--plugin-dir', opts.pluginDir] : []),
    ...(opts.pluginDir ? ['--setting-sources', 'user'] : []),
    ...(opts.resume ? ['--resume', opts.resume] : []),
    ...(opts.resume && opts.fork ? ['--fork-session'] : []),
  ];
}

// The environment of a run: ronin's own (`base`), with neither NODE_ENV —
// production in the image, which would make the agent's `pnpm install` skip
// its devDependencies — nor ANTHROPIC_API_KEY: a key wins over the
// account's login in claude -p, and every run goes on the account's
// subscription. With `sealed`, only AGENT_ENV_KEYS of it (#257).
export function claudeEnv(base: NodeJS.ProcessEnv, vars: Record<string, string>, sealed: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = sealed ? sealedAgentEnv(base, vars) : { ...base, ...vars };
  delete env.NODE_ENV;
  delete env.ANTHROPIC_API_KEY;

  return env;
}

// Runs `fn` with the account's Claude config in `env`. As root, the
// account's own directory, with its `claude login`. As an agent's user, an
// empty one for the run and the account's token (run-config.ts), never the
// account's directory; deleted however the run ends. With `keep.dir`, that
// one instead, the user's and kept when the run ends: a conversation that
// resumes its agent's session in a later process (#772).
export async function withClaudeConfig<T>(
  account: string,
  claudeConfigDir: string | undefined,
  runAs: AgentUser | undefined,
  env: NodeJS.ProcessEnv,
  label: string,
  fn: (env: NodeJS.ProcessEnv) => Promise<T>,
  keep: { dir?: string } = {},
): Promise<T> {
  if (!runAs) return fn(claudeConfigDir ? { ...env, CLAUDE_CONFIG_DIR: claudeConfigDir } : env);

  const token = await claudeAccountToken(account);
  if (!token) {
    throw new ClaudeTokenMissingError(
      `La cuenta de Claude «${account}» no tiene token. Corre \`docker compose exec ronin claude setup-token\` y pega el token en Ajustes → Workspaces → Claude, en la cuenta.`,
    );
  }

  if (keep.dir) {
    await keptConfigDir(keep.dir, runAs);
    return fn({ ...env, CLAUDE_CONFIG_DIR: keep.dir, CLAUDE_CODE_OAUTH_TOKEN: token });
  }

  const runDir = await makeRunConfigDir(runAs);
  try {
    return await fn({ ...env, CLAUDE_CONFIG_DIR: runDir, CLAUDE_CODE_OAUTH_TOKEN: token });
  } finally {
    await removeRunConfigDir(runDir).catch((error) => log.error(`[${label}] no se pudo borrar la configuración de la corrida`, error));
  }
}

export interface ClaudeProcess {
  command: string;
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  // The account's own config dir, which its usage is kept under, whatever
  // config the run gets (claude-usage.ts).
  claudeConfigDir: string;
  // How the log names the run.
  label: string;
  timeoutMs: number;
  runAs?: Pick<AgentUser, 'uid' | 'gid'>;
  // Told the pid of `claude` as soon as it starts: the actions server
  // answers only it and its descendants (actions/peer.ts).
  onSpawn?: (pid: number) => void;
  // Every step and the totals, as they stream (run-record.ts).
  sink?: RunSink;
}

// How a run ended. `limit`: the account's quota ran out, until `reset`
// (already in the quota registry). `failed`: why, with claude's own words.
export type ClaudeOutcome =
  | { kind: 'succeeded'; output: string }
  | { kind: 'timed_out'; output: string; message: string }
  | { kind: 'limit'; output: string; reset: LimitReset; message: string }
  // Its login doesn't work (platform/agents/agent-login.ts).
  | { kind: 'login'; output: string; message: string }
  | { kind: 'failed'; output: string; message: string };

// Streamed line by line into the logger (instead of buffering the whole run
// and returning it only at the end): a task can run for half an hour, and
// the log would go dark for all of it. Rejects only when `claude` can't
// start at all.
export function spawnClaude(run: ClaudeProcess): Promise<ClaudeOutcome> {
  const { command, label, claudeConfigDir, sink } = run;

  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      run.args,
      // stdin explicitly closed ('ignore'): an unset stdio here defaults to
      // an open, never-written pipe, which makes `claude -p` wait ~3s for
      // input before warning and proceeding without it on every single run.
      { cwd: run.cwd, env: run.env, stdio: ['ignore', 'pipe', 'pipe'], ...(run.runAs ? { uid: run.runAs.uid, gid: run.runAs.gid } : {}) },
    );

    if (child.pid !== undefined) run.onSpawn?.(child.pid);
    let finalResult = '';
    // The last thing it said: when claude exits without a word on stderr (an
    // API error, a message the model's safeguards flagged), that's why.
    let lastSaid = '';
    let stderr = '';
    let timedOut = false;
    let usageLimitHit = false;
    let loginLost = '';
    const noteLogin = (text: string) => {
      if (LOGIN_LOST_PATTERN.test(text)) loginLost = text;
    };
    // What the run knows of the limit it hit, and of the account's windows.
    let limitHint: LimitHint = {};
    // The usage it measured, still being written: the run ends after it,
    // so a process that exits right then (a probe, #906) doesn't lose it.
    const writes: Promise<void>[] = [];
    const noteLimit = (hint: LimitHint) => {
      usageLimitHit = true;
      limitHint = { ...limitHint, ...hint };
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, run.timeoutMs);

    const handleStdoutLine = (line: string) => {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        // claude's own notice, printed bare.
        if (USAGE_LIMIT_PATTERN.test(line)) noteLimit(limitHintOfNotice(line));
        noteLogin(line);
        log.info(`[${label}] ${line}`); // non-JSON stray output — surface it as-is rather than drop it
        return;
      }
      const said = eventLimit(event);
      if (said) noteLimit(said);
      if (event.type === 'assistant' && claudeSaid(event)) {
        const text = textOf(event);
        if (event.error === 'authentication_failed') loginLost = text || 'authentication_failed';
        else noteLogin(text);
      }

      if (event.type === 'result') {
        finalResult = String(event.result ?? '');
        sink?.result(resultStats(event));
        if (event.is_error) noteLogin(finalResult);
      } else if (event.type === 'rate_limit_event') {
        writes.push(recordRateLimit(claudeConfigDir, event.rate_limit_info));
        // Its windows, for when the run hits the limit later on.
        const windows = event.rate_limit_info?.unifiedWindows ?? {};
        const fiveHour = usageWindowOf(windows.five_hour);
        const sevenDay = usageWindowOf(windows.seven_day);
        limitHint = { ...limitHint, ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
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
      noteLogin(line);
      stderr += `${line}\n`;
      log.info(`[${label}] ${line}`);
    };

    child.stdout.on('data', makeLineBuffer(handleStdoutLine));
    child.stderr.on('data', makeLineBuffer(handleStderrLine));

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    const limitReset = async (): Promise<LimitReset> => {
      try {
        return await recordUsageLimitHit(claudeConfigDir, limitHint);
      } catch (error) {
        // The quota couldn't be written: the run still ends as a limit,
        // with the reset its output gives, instead of never settling.
        log.error('no se pudo guardar la cuota de la cuenta de Claude', error);

        return limitResetOf(null, limitHint);
      }
    };
    const close = async (code: number | null) => {
      clearTimeout(timer);
      await Promise.all(writes);
      const output = finalResult;
      if (code === 0) resolve({ kind: 'succeeded', output });
      else if (timedOut) resolve({ kind: 'timed_out', output, message: `${command} timed out after ${run.timeoutMs}ms` });
      else if (usageLimitHit) resolve({ kind: 'limit', output, reset: await limitReset(), message: `${command} hit its usage/spend limit` });
      else if (loginLost) resolve({ kind: 'login', output, message: `${command} no tiene sesión: ${loginLost.slice(0, 500)}` });
      else
        resolve({ kind: 'failed', output, message: `${command} exited with code ${code}: ${(stderr.trim() ? stderr : finalResult || lastSaid).slice(-2000)}` });
    };
    child.on('close', (code) => void close(code).catch(reject));
  });
}

// A `claude -p` that stays up and takes its turns on stdin
// (--input-format stream-json), for as long as its caller needs it: a live
// edit session (#752). Each line it prints goes to `onEvent`, parsed;
// `onExit` says why it ended. Its config directory is the caller's
// (withClaudeConfig), as with a run.
export interface ClaudeStreamOptions {
  command: string;
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  label: string;
  runAs?: Pick<AgentUser, 'uid' | 'gid'>;
  onEvent: (event: any) => void;
  onExit: (why: string) => void;
  // Told its pid as soon as it starts, as spawnClaude's.
  onSpawn?: (pid: number) => void;
}

export interface ClaudeStream {
  // A message for its stdin: a user turn, or a control request.
  send(message: unknown): void;
  // Closes its stdin and waits for it to go (killed after `graceMs`).
  stop(graceMs?: number): Promise<void>;
}

// Resolves once the process is up; rejects when it can't start.
export function spawnClaudeStream(opts: ClaudeStreamOptions): Promise<ClaudeStream> {
  return new Promise((resolve, reject) => {
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(opts.runAs ? { uid: opts.runAs.uid, gid: opts.runAs.gid } : {}),
    });
    const closed = new Promise<void>((done) => child.once('close', () => done()));
    const read = makeLineBuffer((line) => {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        log.info(`[${opts.label}] ${line}`);
        return;
      }
      opts.onEvent(event);
    });
    child.stdout.on('data', read);
    child.stderr.on('data', (chunk: Buffer) => log.info(`[${opts.label}] ${chunk.toString().trim()}`));
    child.once('error', reject);
    child.once('close', (code) => opts.onExit(`claude terminó (código ${code ?? '?'})`));
    child.once('spawn', () => {
      if (child.pid !== undefined) opts.onSpawn?.(child.pid);
      resolve({
        send: (message) => {
          if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
        },
        stop: async (graceMs = 5_000) => {
          child.stdin.end();
          const kill = setTimeout(() => child.kill('SIGTERM'), graceMs);
          await closed;
          clearTimeout(kill);
        },
      });
    });
  });
}
