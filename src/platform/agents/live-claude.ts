import { relative } from 'node:path';
import type { AgentUser } from './agent-user.js';
import { APP_PROCESS_ENV } from '../workers/process.js';
import { rateLimitHint, recordRateLimit, recordUsageLimitHit, usageWindowOf, type LimitHint } from '../claude/claude-usage.js';
import { claudeEnv, eventLimit, spawnClaudeStream, withClaudeConfig, type ClaudeStream } from '../integrations/claude/process.js';

// The agent of a conversation that lasts (#752, #772): one `claude -p` that
// stays up for the whole session and takes each message as a new turn
// (platform's spawnClaudeStream), so the second one doesn't pay for
// starting it and reading the code again. Sealed, as the checkout's user,
// with ronin's plugin and tools to read and edit, nothing else: no Bash, so
// it runs no command, makes no commit and pushes nothing. What it changes is
// the checkout's files. Unless it's given `commands`: then Bash, for those
// alone (the companion's `ronin-act`, for a preview's data). A live edit session on a preview uses it, and so
// does a spec's conversation, which also picks up where an earlier process
// left off (`resume`, with its config directory kept between them).

export const LIVE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];

export interface LiveClaudeOptions {
  command: string;
  cwd: string;
  user: AgentUser | null;
  account: string;
  claudeConfigDir: string;
  model?: string;
  effort?: string;
  // ronin's plugin, where its skills are.
  pluginDir: string;
  label: string;
  // Its tools besides the skill: LIVE_TOOLS by default.
  tools?: string[];
  // The agent's session to go on with (--resume), from an earlier process.
  resume?: string;
  // On a copy of it (--fork-session): the session itself stays as it was.
  fork?: boolean;
  // Also what it says and thinks between steps, as steps: a spec's
  // conversation shows it while it answers (#772).
  textSteps?: boolean;
  // A config directory of its own that outlives the process, where the
  // agent keeps its sessions: without it, an empty one for the process,
  // deleted when it ends, and nothing to resume.
  configDir?: string;
  // The only commands it may run, by their first word (`ronin-act`): with
  // them it has Bash, and anything else is refused (--permission-mode
  // dontAsk). Without them, no Bash.
  commands?: string[];
  // More of its environment, like the actions' URL and credential.
  env?: Record<string, string>;
  // Its pid, as soon as it starts: the actions server answers only it.
  onSpawn?: (pid: number) => void;
}

export interface TurnResult {
  ok: boolean;
  reply: string;
  // The session's cost so far: stream-json's total is the session's.
  costUsd: number | null;
  durationMs: number;
  interrupted: boolean;
}

// The agent's environment: sealed, and marked as an app's process, like the
// session's own (worker.ts). The sealed environment would drop the mark,
// and the runner's drain would wait for this claude, which lasts as long as
// the session (it stopped a deploy of the runner until the session closed).
export function liveEnv(base: NodeJS.ProcessEnv, user: Pick<AgentUser, 'home'> | null, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return claudeEnv(base, { ...extra, [APP_PROCESS_ENV]: '1', ...(user ? { HOME: user.home } : {}) }, true);
}

// A step in the words the chat shows.
export function stepLine(name: string, input: Record<string, unknown>, cwd: string): string | null {
  const path = (key: string) => {
    const value = String(input[key] ?? '');
    return value.startsWith('/') ? relative(cwd, value) : value;
  };
  switch (name) {
    case 'Read':
      return `Leyó ${path('file_path')}`;
    case 'Edit':
      return `Editó ${path('file_path')}`;
    case 'Write':
      return `Escribió ${path('file_path')}`;
    case 'Grep':
      return `Buscó «${String(input.pattern ?? '')}»${input.path && path('path') ? ` en ${path('path')}` : ''}`;
    case 'Glob':
      return `Buscó archivos «${String(input.pattern ?? '')}»`;
    case 'Skill':
      return 'Leyó la skill de la sesión';
    case 'Bash':
      return String(input.command ?? '').includes('app.exec') ? 'Corrió un comando en la preview' : 'Corrió un comando';
    default:
      return null;
  }
}

// What the agent says between steps, as a step: its first line, short.
export function textStep(text: string): string | null {
  const line = text
    .trim()
    .split('\n')[0]!
    .replace(/[*_`#>]/g, '')
    .trim();
  if (!line) return null;

  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

// The file a tool call writes, relative to the checkout; null for one that
// only reads, or writes outside it.
export function editedPath(name: string, input: Record<string, unknown>, cwd: string): string | null {
  if (name !== 'Edit' && name !== 'Write') return null;
  const value = String(input.file_path ?? '');
  if (!value) return null;
  const path = value.startsWith('/') ? relative(cwd, value) : value;

  return path && !path.startsWith('..') ? path : null;
}

// Its command line: stream-json both ways, the plugin's skills, the tools
// it has and nothing else, and the agent's session to go on with.
export function liveArgs(opts: Pick<LiveClaudeOptions, 'pluginDir' | 'model' | 'effort' | 'tools' | 'resume' | 'fork' | 'commands'>): string[] {
  const tools = [...(opts.tools ?? LIVE_TOOLS), 'Skill'];
  const commands = opts.commands ?? [];
  // With commands, Bash only for them: what isn't allowed is refused, not asked.
  const permissions = commands.length
    ? ['--permission-mode', 'dontAsk', '--allowedTools', [...tools, ...commands.map((c) => `Bash(${c} *)`)].join(',')]
    : ['--permission-mode', 'bypassPermissions'];

  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    ...permissions,
    '--tools',
    [...tools, ...(commands.length ? ['Bash'] : [])].join(','),
    '--strict-mcp-config',
    '--plugin-dir',
    opts.pluginDir,
    '--setting-sources',
    'user',
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...(opts.resume ? ['--resume', opts.resume, ...(opts.fork ? ['--fork-session'] : [])] : []),
  ];
}

type Turn = { resolve: (r: TurnResult) => void; onStep: (line: string) => void; onEdit: (path: string) => void; started: number; interrupted: boolean };

export class LiveClaude {
  private stream: ClaudeStream | null = null;
  private ended: Promise<void> | null = null;
  private turn: Turn | null = null;
  private exitListeners: Array<(why: string) => void> = [];
  private agentSession: string | null;
  // What it learns of the account's quota, into the registry (#508) as a
  // run's would: without it the tick sees the account with quota and
  // wakes the conversation again on every pass.
  private quotaWrites: Promise<void>[] = [];
  private limitHint: LimitHint = {};
  private limit: LimitHint | null = null;

  constructor(private readonly opts: LiveClaudeOptions) {
    this.agentSession = opts.resume ?? null;
  }

  // The agent's own session id, once it says it: what a later process resumes.
  get sessionId(): string | null {
    return this.agentSession;
  }

  get busy(): boolean {
    return this.turn !== null;
  }

  // Starts it; resolves once the process is up. Its config directory lives
  // as long as it does (withClaudeConfig).
  start(): Promise<void> {
    const { opts } = this;
    const args = liveArgs(opts);
    const env = liveEnv(process.env, opts.user, opts.env);

    return new Promise((resolveStart, rejectStart) => {
      const keep = opts.configDir ? { dir: opts.configDir } : {};
      this.ended = withClaudeConfig(
        opts.account,
        opts.claudeConfigDir || undefined,
        opts.user ?? undefined,
        env,
        opts.label,
        async (runEnv) => {
          let exited!: () => void;
          const gone = new Promise<void>((done) => {
            exited = done;
          });
          try {
            this.stream = await spawnClaudeStream({
              command: opts.command,
              cwd: opts.cwd,
              args,
              env: runEnv,
              label: opts.label,
              ...(opts.user ? { runAs: opts.user } : {}),
              ...(opts.onSpawn ? { onSpawn: opts.onSpawn } : {}),
              onEvent: (event) => this.handle(event),
              onExit: (why) => {
                this.stream = null;
                this.finishTurn({ ok: false, reply: why });
                for (const listener of this.exitListeners) listener(why);
                exited();
              },
            });
          } catch (error) {
            rejectStart(error);
            return;
          }
          resolveStart();
          await gone;
        },
        keep,
      ).catch(rejectStart);
    });
  }

  onExit(listener: (why: string) => void): void {
    this.exitListeners.push(listener);
  }

  // One request: resolves when the agent answers it (or is stopped).
  // `onEdit`: each file it writes, relative to the checkout.
  ask(text: string, onStep: (line: string) => void, onEdit: (path: string) => void = () => {}): Promise<TurnResult> {
    const refused = (reply: string) => Promise.resolve({ ok: false, reply, costUsd: null, durationMs: 0, interrupted: false });
    if (!this.stream) return refused('el agente de la sesión no está corriendo');
    if (this.turn) return refused('el agente todavía está con el pedido anterior');

    const stream = this.stream;
    return new Promise((resolve) => {
      this.turn = { resolve, onStep, onEdit, started: Date.now(), interrupted: false };
      stream.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    });
  }

  // Stops the request going on; the session goes on.
  interrupt(): void {
    if (!this.turn || !this.stream) return;
    this.turn.interrupted = true;
    this.stream.send({ type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } });
  }

  async stop(): Promise<void> {
    await this.stream?.stop();
    await this.ended;
  }

  private handle(event: any): void {
    if (typeof event.session_id === 'string' && event.session_id) this.agentSession = event.session_id;
    this.watchQuota(event);
    if (!this.turn) return;
    if (event.type === 'assistant') {
      for (const block of event.message?.content ?? []) {
        if (this.opts.textSteps && block.type === 'thinking') this.turn.onStep('Pensando');
        if (this.opts.textSteps && block.type === 'text') {
          const said = textStep(String(block.text ?? ''));
          if (said) this.turn.onStep(said);
        }
        if (block.type !== 'tool_use') continue;
        const line = stepLine(block.name, block.input ?? {}, this.opts.cwd);
        if (line) this.turn.onStep(line);
        const edited = editedPath(block.name, block.input ?? {}, this.opts.cwd);
        if (edited) this.turn.onEdit(edited);
      }
    } else if (event.type === 'result') {
      const reply = String(event.result ?? '').trim();
      const result = {
        ok: !event.is_error,
        reply: event.is_error && this.turn.interrupted ? '' : reply,
        ...(typeof event.total_cost_usd === 'number' ? { costUsd: event.total_cost_usd } : {}),
      };
      // Out of quota: the turn ends once the registry knows, so whoever reads it next finds the account out.
      if (event.is_error && this.limit) {
        void this.recordLimit().then(() => this.finishTurn(result));
        return;
      }

      this.quotaWrites = [];
      this.finishTurn(result);
    }
  }

  private watchQuota(event: any): void {
    if (event.type === 'rate_limit_event') {
      this.quotaWrites.push(recordRateLimit(this.opts.claudeConfigDir, event.rate_limit_info));
      const windows = event.rate_limit_info?.unifiedWindows ?? {};
      const fiveHour = usageWindowOf(windows.five_hour);
      const sevenDay = usageWindowOf(windows.seven_day);
      this.limitHint = { ...this.limitHint, ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
    }
    const hit = event.type === 'rate_limit_event' ? rateLimitHint(event.rate_limit_info) : eventLimit(event);
    if (hit) this.limit = { ...this.limit, ...hit };
  }

  // The limit it hit, after what it measured before: never throws.
  private async recordLimit(): Promise<void> {
    const writes = this.quotaWrites;
    const limit = this.limit;
    this.quotaWrites = [];
    this.limit = null;
    await Promise.all(writes);
    if (limit) await recordUsageLimitHit(this.opts.claudeConfigDir, { ...this.limitHint, ...limit });
  }

  private finishTurn(r: { ok: boolean; reply: string; costUsd?: number }): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    turn.resolve({ ok: r.ok, reply: r.reply, costUsd: r.costUsd ?? null, durationMs: Date.now() - turn.started, interrupted: turn.interrupted });
  }
}
