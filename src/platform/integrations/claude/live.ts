import { claudeModel } from './model-name.js';
import { relative } from 'node:path';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import type { AgentRunUser, LiveAccess, LiveAgent, LiveAgentOptions, TurnHooks, TurnResult } from '../contract/agent.js';
import { failedStep, ranStep, textStep } from '@platform/agents/live-steps.js';
import { rateLimitHint, recordRateLimit, recordUsageLimitHit, usageWindowOf, type LimitHint } from '@platform/claude/claude-usage.js';
import { claudeEnv, eventLimit, LOGIN_LOST_PATTERN, spawnClaudeStream, withClaudeConfig, type ClaudeStream } from './process.js';

// Claude's LiveAgent (#752, #772, #921): one `claude -p` that stays up for
// the whole session and takes each message as a new turn (spawnClaudeStream).
// Its access is its tools, and nothing else: no Bash, so it runs no command,
// makes no commit and pushes nothing, unless it's given `commands`: then
// Bash, for those alone (the companion's `ronin-act`).

// The tools of each access, besides the skill.
export const ACCESS_TOOLS: Record<LiveAccess, string[]> = {
  read: ['Read', 'Glob', 'Grep'],
  edit: ['Read', 'Edit', 'Write', 'Glob', 'Grep'],
};

// The web, for an agent that may search it: a search, and a page it found.
export const WEB_TOOLS = ['WebSearch', 'WebFetch'];

// What the agent needs of its connection on top of what any live agent gets.
export interface LiveClaudeOptions extends LiveAgentOptions {
  command: string;
  account: string;
  claudeConfigDir: string;
  // A turn that found the account without a login (agent-login.ts).
  onLoginLost?: () => void;
}

// The agent's environment: sealed, and marked as an app's process, like the
// session's own (worker.ts). The sealed environment would drop the mark,
// and the runner's drain would wait for this claude, which lasts as long as
// the session (it stopped a deploy of the runner until the session closed).
export function liveEnv(base: NodeJS.ProcessEnv, user: Pick<AgentRunUser, 'home'> | null, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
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
    case 'WebSearch':
      return input.query ? `Buscó en internet «${String(input.query)}»` : 'Buscó en internet';
    case 'WebFetch':
      return `Leyó ${String(input.url ?? 'una página')}`;
    case 'Bash':
      return ranStep(String(input.command ?? ''));
    default:
      return null;
  }
}

// The files a tool call writes, relative to the checkout: the one Edit or
// Write writes, or the ones `git rm` deletes (the companion's way to delete
// a file); none for one that only reads, or writes outside it.
export function editedPaths(name: string, input: Record<string, unknown>, cwd: string): string[] {
  const inside = (value: string) => {
    const path = value.startsWith('/') ? relative(cwd, value) : value;

    return path && !path.startsWith('..') ? [path] : [];
  };
  if (name === 'Edit' || name === 'Write') return inside(String(input.file_path ?? ''));
  if (name !== 'Bash') return [];

  return removedPaths(String(input.command ?? '')).flatMap(inside);
}

// The paths of a `git rm` command line: its words after the flags, without
// their quotes. Nothing for any other command.
export function removedPaths(command: string): string[] {
  const words = command.trim().match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
  if (words[0] !== 'git' || words[1] !== 'rm') return [];

  const paths: string[] = [];
  let flags = true;
  for (const word of words.slice(2)) {
    if (flags && word === '--') {
      flags = false;
      continue;
    }

    if (flags && word.startsWith('-')) continue;
    paths.push(word.replace(/^(['"])(.*)\1$/, '$2'));
  }

  return paths;
}

// The steps of a tool result's commands that failed (#1124): the command,
// by its call in `commands`, and the last line of what it said. Each call
// leaves `commands` once its result comes.
export function failedCommandSteps(content: unknown, commands: Map<string, string>): string[] {
  if (!Array.isArray(content)) return [];

  return content.flatMap((c: any) => {
    const id = c?.type === 'tool_result' ? String(c.tool_use_id ?? '') : '';
    const command = commands.get(id);
    if (command === undefined) return [];
    commands.delete(id);
    if (!c.is_error) return [];

    const text = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? c.content.map((p: any) => String(p?.text ?? '')).join('\n') : '';

    return [failedStep(command, text)];
  });
}

// Its command line: stream-json both ways, the plugin's skills, the tools
// it has and nothing else, and the agent's session to go on with.
export function liveArgs(
  opts: Pick<LiveClaudeOptions, 'pluginDir' | 'model' | 'effort' | 'access' | 'resume' | 'fork' | 'commands' | 'partialText' | 'web'>,
): string[] {
  const tools = [...ACCESS_TOOLS[opts.access], 'Skill', ...(opts.web ? WEB_TOOLS : [])];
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
    ...(opts.partialText ? ['--include-partial-messages'] : []),
    ...permissions,
    '--tools',
    [...tools, ...(commands.length ? ['Bash'] : [])].join(','),
    '--strict-mcp-config',
    '--plugin-dir',
    opts.pluginDir,
    '--setting-sources',
    'user',
    ...(opts.model ? ['--model', claudeModel(opts.model)] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...(opts.resume ? ['--resume', opts.resume, ...(opts.fork ? ['--fork-session'] : [])] : []),
  ];
}

type Turn = {
  resolve: (r: TurnResult) => void;
  onStep: (line: string) => void;
  onEdit: (path: string) => void;
  hooks: TurnHooks;
  started: number;
  interrupted: boolean;
  // The text of its message under way, what it said before it in this turn,
  // and the messages told it hasn't read yet (#931).
  text: string;
  said: string;
  told: number;
  // The context its last message read and wrote, and that message's model.
  context: number | null;
  model: string | null;
};

// The tokens of a message's context: what it read, cached or not, and what it wrote.
function contextOf(usage: any): number | null {
  if (!usage || typeof usage.input_tokens !== 'number') return null;

  const count = (key: string) => (typeof usage[key] === 'number' ? (usage[key] as number) : 0);

  return count('input_tokens') + count('cache_read_input_tokens') + count('cache_creation_input_tokens') + count('output_tokens');
}

// The most a model takes, from the `modelUsage` of a turn's result: its
// model's, or the largest of the ones it used; null when it doesn't say.
export function windowOf(modelUsage: unknown, model: string | null): number | null {
  if (!modelUsage || typeof modelUsage !== 'object') return null;

  const windowIn = (u: any) => (typeof u?.contextWindow === 'number' && u.contextWindow > 0 ? (u.contextWindow as number) : null);
  const usages = modelUsage as Record<string, unknown>;
  const own = model ? windowIn(usages[model]) : null;
  if (own) return own;

  const all = Object.values(usages).flatMap((u) => windowIn(u) ?? []);

  return all.length ? Math.max(...all) : null;
}

// What the turn wrote so far: its earlier messages, then the one under way.
const joined = (...texts: string[]) =>
  texts
    .map((t) => t.trim())
    .filter(Boolean)
    .join('\n\n');

// The turn claude opens on its own for messages the last one didn't read
// (#931): what it does is kept until follow() takes it.
type Carried = { steps: string[]; edits: string[]; result: TurnResult | null; take: ((r: TurnResult) => void) | null };

export class LiveClaude implements LiveAgent {
  private stream: ClaudeStream | null = null;
  private ended: Promise<void> | null = null;
  private turn: Turn | null = null;
  private carried: Carried | null = null;
  private exitListeners: Array<(why: string) => void> = [];
  private agentSession: string | null;
  // What it learns of the account's quota, into the registry (#508) as a
  // run's would: without it the tick sees the account with quota and
  // wakes the conversation again on every pass.
  private quotaWrites: Promise<void>[] = [];
  private limitHint: LimitHint = {};
  private limit: LimitHint | null = null;
  // The commands it runs, by their tool call: a failed one says which (#1124).
  private commands = new Map<string, string>();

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
  ask(text: string, onStep: (line: string) => void, onEdit: (path: string) => void = () => {}, hooks: TurnHooks = {}): Promise<TurnResult> {
    return this.send([{ type: 'text', text }], onStep, onEdit, hooks);
  }

  // The session goes on with a summary of what came before (#1079): claude's
  // `/compact`, sent as one more message, as the Agent SDK sends its slash
  // commands (a text of its own, not in blocks). It says `compact_boundary`
  // and ends the turn with its `result`. Not tried yet with the CLI itself.
  compact(): Promise<TurnResult> {
    return this.send(
      '/compact',
      () => {},
      () => {},
      {},
    );
  }

  private send(content: unknown, onStep: (line: string) => void, onEdit: (path: string) => void, hooks: TurnHooks): Promise<TurnResult> {
    const refused = (reply: string) => Promise.resolve({ ok: false, reply, costUsd: null, durationMs: 0, interrupted: false });
    if (!this.stream) return refused('el agente de la sesión no está corriendo');
    if (this.turn) return refused('el agente todavía está con el pedido anterior');

    const stream = this.stream;
    return new Promise((resolve) => {
      this.turn = { resolve, onStep, onEdit, hooks, started: Date.now(), interrupted: false, text: '', said: '', told: 0, context: null, model: null };
      stream.send({ type: 'user', message: { role: 'user', content } });
    });
  }

  // A message for the turn under way: claude reads it with the next tool's
  // result; if the turn ends before, it opens another for it (follow).
  tell(text: string): boolean {
    if (!this.turn || !this.stream) return false;
    this.turn.told++;
    this.stream.send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });

    return true;
  }

  // The turn for what the last one didn't read: what it did so far, then the rest as it comes.
  follow(onStep: (line: string) => void, onEdit: (path: string) => void = () => {}, hooks: TurnHooks = {}): Promise<TurnResult> {
    const carried = this.carried;
    if (!carried) return Promise.resolve({ ok: false, reply: 'no hay un turno que seguir', costUsd: null, durationMs: 0, interrupted: false });
    this.carried = null;
    for (const step of carried.steps) onStep(step);
    for (const path of carried.edits) onEdit(path);
    if (carried.result) return Promise.resolve(carried.result);
    const turn = this.turn;
    if (turn) {
      Object.assign(turn, { onStep, onEdit, hooks });
      if (turn.text || turn.said) hooks.onText?.(joined(turn.said, turn.text));
    }

    return new Promise((resolve) => (carried.take = resolve));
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
    if (event.type === 'stream_event') {
      const e = event.event;
      // A new message goes after what it said before: the turn's text only grows.
      if (e?.type === 'message_start') {
        this.turn.said = joined(this.turn.said, this.turn.text);
        this.turn.text = '';
      }
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
        this.turn.text += String(e.delta.text ?? '');
        this.turn.hooks.onText?.(joined(this.turn.said, this.turn.text));
      }
    } else if (event.type === 'user') {
      // A tool's result: what was told before it goes with it, and the agent reads it now.
      const toolResult = Array.isArray(event.message?.content) && event.message.content.some((c: { type?: string }) => c?.type === 'tool_result');
      if (toolResult && this.turn.told > 0) {
        this.turn.told = 0;
        this.turn.hooks.onHeard?.();
      }
      const failed = failedCommandSteps(event.message?.content, this.commands);
      for (const step of failed) this.turn.onStep(step);
    } else if (event.type === 'assistant') {
      // A subagent's message isn't the session's context.
      const context = event.parent_tool_use_id ? null : contextOf(event.message?.usage);
      if (context !== null) {
        this.turn.context = context;
        this.turn.model = typeof event.message?.model === 'string' ? event.message.model : this.turn.model;
      }
      for (const block of event.message?.content ?? []) {
        if (this.opts.textSteps && block.type === 'thinking') this.turn.onStep('Pensando');
        // Its text as it comes says it already (partialText): not a step too.
        if (this.opts.textSteps && !this.opts.partialText && block.type === 'text') {
          const said = textStep(String(block.text ?? ''));
          if (said) this.turn.onStep(said);
        }
        if (block.type !== 'tool_use') continue;
        if (block.name === 'Bash' && block.id) this.commands.set(String(block.id), String(block.input?.command ?? ''));
        const line = stepLine(block.name, block.input ?? {}, this.opts.cwd);
        if (line) this.turn.onStep(line);
        for (const edited of editedPaths(block.name, block.input ?? {}, this.opts.cwd)) this.turn.onEdit(edited);
      }
    } else if (event.type === 'result') {
      const reply = String(event.result ?? '').trim();
      if (event.is_error && LOGIN_LOST_PATTERN.test(reply)) this.opts.onLoginLost?.();
      const result = {
        ok: !event.is_error,
        reply: event.is_error && this.turn.interrupted ? '' : reply,
        ...(typeof event.total_cost_usd === 'number' ? { costUsd: event.total_cost_usd } : {}),
        ...(this.turn.context !== null ? { context: { used: this.turn.context, window: windowOf(event.modelUsage, this.turn.model) } } : {}),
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

  private finishTurn(r: Pick<TurnResult, 'ok' | 'reply' | 'context'> & { costUsd?: number }): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    const result: TurnResult = {
      ok: r.ok,
      reply: r.reply,
      costUsd: r.costUsd ?? null,
      durationMs: Date.now() - turn.started,
      interrupted: turn.interrupted,
      ...(turn.said ? { said: turn.said } : {}),
      ...(turn.told > 0 ? { unheard: turn.told } : {}),
      ...(r.context ? { context: r.context } : {}),
    };
    // What it didn't read, claude answers in a turn of its own, right after: kept for follow().
    // Not after an interrupt: whether claude goes on then isn't sure, and the process goes (TurnAgent).
    if (turn.told > 0 && this.stream && !turn.interrupted) this.carry();
    turn.resolve(result);
  }

  private carry(): void {
    const carried: Carried = { steps: [], edits: [], result: null, take: null };
    this.carried = carried;
    this.turn = {
      resolve: (r) => (carried.take ? carried.take(r) : (carried.result = r)),
      onStep: (line) => carried.steps.push(line),
      onEdit: (path) => carried.edits.push(path),
      hooks: {},
      started: Date.now(),
      interrupted: false,
      text: '',
      said: '',
      told: 0,
      context: null,
      model: null,
    };
  }
}
