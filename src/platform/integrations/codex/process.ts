import { sizeOf, type ModelSize } from '@platform/config/model-size.js';
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';

// The app-server of a conversation (live.ts) starts here too: only this file starts codex.
export { spawn as spawnCodexProcess };
export type CodexChild = ChildProcessWithoutNullStreams;
// One without stdin, as the login runs (login.ts).
export type CodexProcessHandle = ChildProcess;
import { relative } from 'node:path';
import { stopOnAbort } from '../stop-child.js';
import { log } from '@platform/logger.js';
import { sealedAgentEnv } from '@platform/agents/sealed-env.js';
import type { AgentRunUser, AgentStats, AgentStep } from '../contract/agent.js';
import type { CodexTokens } from './quota.js';

// One `codex exec --json` run, start to end (#921), for the Codex agent
// (agent.ts). Like Claude's (claude/process.ts), everything comes in
// explicit and the run ends in an outcome, not an error. The prompt goes on
// stdin (`-`): a task's prompt can be tens of KB.

const MAX_LOG_LINE = 2000;

// What codex says when the account's plan runs out: "You've hit your usage
// limit. … try again in 2 days 3 hours" (or "at 3:15 PM"). Only read where
// codex itself speaks (a failed turn, an error event, stderr), never the
// agent's own words.
export const CODEX_LIMIT_PATTERN = /usage limit|hit your [\w ]{0,20}limit|usage_limit_reached|usageLimitExceeded/i;

// What codex says when its login no longer works (#921): a token that
// expired and couldn't be refreshed, one revoked, no login at all. Read in
// the same places as the limit; never the agent's words.
export const CODEX_LOGIN_PATTERN =
  /\b401\b[^\n]{0,40}unauthori[sz]ed|unauthori[sz]ed[^\n]{0,40}\b401\b|refresh[_ ]token[_ ](expired|reused|invalidated)|token could not be refreshed|log ?in again|not logged in|token_expired/i;

// When the notice says the quota comes back, if it says it as a span
// ("in 2 days 3 hours 10 minutes"); undefined otherwise.
export function codexLimitReset(text: string, now = new Date()): string | undefined {
  const span = /try again in ([^.]+)/i.exec(text)?.[1];
  if (!span) return undefined;

  const units: Record<string, number> = { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1_000 };
  let ms = 0;
  for (const [, n, unit] of span.matchAll(/(\d+)\s*(day|hour|minute|second)s?/gi)) ms += Number(n) * units[unit!.toLowerCase()]!;

  return ms > 0 ? new Date(now.getTime() + ms).toISOString() : undefined;
}

// The model codex runs with (#1048). A size of ronin's defaults (large,
// medium, small, or the Claude name it used to be) goes to the account's
// model for it (`sizes`), and without one to codex's default. A Claude id
// isn't codex's: its default too. Any other name is codex's own.
// Through a gateway (#1302), any model it lists goes, Anthropic's too.
export function codexModel(model: string | undefined, sizes: Partial<Record<ModelSize, string>> = {}, gateway = false): string | undefined {
  if (!model) return undefined;

  const size = sizeOf(model);
  if (size) return sizes[size];
  if (/^claude-/i.test(model) && !gateway) return undefined;

  return model;
}

// The effort goes in the run's config.toml (home.ts), with the rest of its settings.
export interface CodexArgsOptions {
  model?: string;
  // The agent's session to go on with; on a copy of it, with `fork`.
  resume?: string;
  fork?: boolean;
  // Without any approval or sandbox of its own: the run's checkout, its
  // user and its sealed environment are the containment, as with Claude's
  // bypassPermissions (docs/DESIGN.md §7.1). Off, the sandbox of its config.
  bypass: boolean;
}

export function codexExecArgs(opts: CodexArgsOptions): string[] {
  const command = opts.resume ? (opts.fork ? ['exec', 'fork', opts.resume] : ['exec', 'resume', opts.resume]) : ['exec'];

  return [
    ...command,
    '--json',
    '--skip-git-repo-check',
    ...(opts.bypass ? ['--dangerously-bypass-approvals-and-sandbox'] : []),
    ...(opts.model ? ['--model', opts.model] : []),
    '-',
  ];
}

// A run's environment: sealed, with its CODEX_HOME, and without OpenAI's
// keys, which would win over the account's login.
export function codexEnv(base: NodeJS.ProcessEnv, vars: Record<string, string>, sealed: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = sealed ? sealedAgentEnv(base, vars) : { ...base, ...vars };
  delete env.NODE_ENV;
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;

  return env;
}

function truncate(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_LOG_LINE ? `${oneLine.slice(0, MAX_LOG_LINE)}… [truncated]` : oneLine;
}

const shown = (path: string, cwd?: string) => (cwd && path.startsWith('/') ? relative(cwd, path) : path);

// An item of the run, as the steps its record shows: what it says, the
// commands it runs (as Claude's Bash), the files it changes, the tools of
// its MCP servers, and what failed. Its reasoning and plan are left out.
export function codexSteps(event: any, cwd?: string): AgentStep[] {
  const item = event.item;
  if (!item) return [];
  if (event.type === 'item.started') {
    if (item.type === 'command_execution') return [{ kind: 'tool', name: 'Bash', summary: `$ ${truncate(String(item.command ?? ''))}` }];
    if (item.type === 'mcp_tool_call') return [{ kind: 'tool', name: `${item.server}.${item.tool}`, summary: truncate(JSON.stringify(item.arguments ?? {})) }];
    if (item.type === 'web_search') return [{ kind: 'tool', name: 'WebSearch', summary: truncate(String(item.query ?? '')) }];
    return [];
  }
  if (event.type !== 'item.completed') return [];

  switch (item.type) {
    case 'agent_message':
      return item.text?.trim() ? [{ kind: 'text', text: truncate(item.text) }] : [];
    case 'file_change':
      return [{ kind: 'tool', name: 'Edit', summary: (item.changes ?? []).map((c: any) => shown(String(c.path ?? ''), cwd)).join(', ') }];
    case 'command_execution':
      return typeof item.exit_code === 'number' && item.exit_code !== 0
        ? [{ kind: 'tool_error', text: truncate(`${item.command} (código ${item.exit_code}): ${String(item.aggregated_output ?? '').slice(-500)}`) }]
        : [];
    case 'mcp_tool_call':
      return item.status === 'failed' ? [{ kind: 'tool_error', text: truncate(String(item.error?.message ?? `${item.server}.${item.tool} falló`)) }] : [];
    default:
      return [];
  }
}

function logStep(label: string, step: AgentStep): void {
  if (step.kind === 'text') log.info(`[${label}] ${step.text}`);
  else if (step.kind === 'tool') log.info(`[${label}] → ${step.name}: ${step.summary}`);
  else log.error(`[${label}] tool error: ${step.text}`);
}

export interface CodexProcess {
  command: string;
  cwd: string;
  args: string[];
  prompt: string;
  env: NodeJS.ProcessEnv;
  label: string;
  timeoutMs: number;
  runAs?: Pick<AgentRunUser, 'uid' | 'gid'>;
  onSpawn?: (pid: number) => void;
  // Aborted when the run is cancelled (#1192).
  signal?: AbortSignal;
  onStep?: (step: AgentStep) => void;
  onStats?: (stats: AgentStats) => void;
  // What the session it goes on with had used before: codex counts a
  // session's tokens from its beginning, a fork's from the original's.
  usedBefore?: CodexTokens;
}

// How a run ended. `limit`: the account's plan ran out, until `resetAt` if
// codex said it.
export type CodexOutcome =
  | { kind: 'succeeded'; output: string }
  | { kind: 'timed_out'; output: string; message: string }
  | { kind: 'limit'; output: string; resetAt?: string; message: string }
  // Its login doesn't work: agent-login.ts.
  | { kind: 'login'; output: string; message: string }
  | { kind: 'failed'; output: string; message: string };

function makeLineBuffer(onLine: (line: string) => void): (chunk: Buffer) => void {
  let buffer = '';
  return (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) onLine(line);
  };
}

// Rejects only when codex can't start at all.
export function spawnCodex(run: CodexProcess): Promise<CodexOutcome> {
  const { command, label } = run;

  return new Promise((resolve, reject) => {
    const child = spawn(command, run.args, {
      cwd: run.cwd,
      env: run.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(run.runAs ? { uid: run.runAs.uid, gid: run.runAs.gid } : {}),
    });
    if (child.pid !== undefined) run.onSpawn?.(child.pid);
    child.stdin.on('error', () => {});
    child.stdin.end(run.prompt);

    let output = '';
    let failure = '';
    let stderr = '';
    let timedOut = false;
    let limit: string | null = null;
    let login: string | null = null;
    const stats: AgentStats = {};
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, run.timeoutMs);
    const letGo = stopOnAbort(child, run.signal);
    const noteLimit = (text: string) => {
      if (CODEX_LIMIT_PATTERN.test(text)) limit = text;
      else if (CODEX_LOGIN_PATTERN.test(text)) login = text;
    };

    const onLine = (line: string) => {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        noteLimit(line);
        log.info(`[${label}] ${line}`);
        return;
      }
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
        stats.sessionId = event.thread_id;
        run.onStats?.({ sessionId: event.thread_id });
      } else if (event.type === 'turn.completed') {
        const usage = event.usage ?? {};
        stats.numTurns = (stats.numTurns ?? 0) + 1;
        // The session's total so far, not the turn's: the last one counts.
        const before = run.usedBefore ?? { input: 0, output: 0, cached: 0 };
        stats.inputTokens = Math.max(0, (usage.input_tokens ?? 0) - before.input);
        stats.outputTokens = Math.max(0, (usage.output_tokens ?? 0) - before.output);
        stats.cacheReadTokens = Math.max(0, (usage.cached_input_tokens ?? 0) - before.cached);
        run.onStats?.({ ...stats });
      } else if (event.type === 'turn.failed') {
        failure = String(event.error?.message ?? 'el turno falló');
        noteLimit(failure);
      } else if (event.type === 'error') {
        const message = String(event.message ?? '');
        noteLimit(message);
        log.info(`[${label}] ${truncate(message)}`);
      } else {
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') output = String(event.item.text ?? '');
        for (const step of codexSteps(event, run.cwd)) {
          logStep(label, step);
          run.onStep?.(step);
        }
      }
    };
    const onStderr = (line: string) => {
      noteLimit(line);
      stderr += `${line}\n`;
      log.info(`[${label}] ${line}`);
    };

    child.stdout.on('data', makeLineBuffer(onLine));
    child.stderr.on('data', makeLineBuffer(onStderr));
    child.on('error', (error) => {
      clearTimeout(timer);
      letGo();
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      letGo();
      if (run.signal?.aborted) resolve({ kind: 'failed', output, message: `${command} was cancelled` });
      else if (timedOut) resolve({ kind: 'timed_out', output, message: `${command} timed out after ${run.timeoutMs}ms` });
      else if (limit !== null) {
        const resetAt = codexLimitReset(limit);
        resolve({ kind: 'limit', output, ...(resetAt ? { resetAt } : {}), message: `${command} hit its usage limit` });
      } else if (code === 0 && !failure) resolve({ kind: 'succeeded', output });
      else if (login !== null) resolve({ kind: 'login', output, message: `${command} no tiene sesión: ${truncate(login)}` });
      else resolve({ kind: 'failed', output, message: `${command} exited with code ${code}: ${(failure || stderr.trim() || output).slice(-2000)}` });
    });
  });
}
