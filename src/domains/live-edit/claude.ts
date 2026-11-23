import { relative } from 'node:path';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { claudeEnv, spawnClaudeStream, withClaudeConfig, type ClaudeStream } from '@platform/integrations/claude/process.js';

// The agent of a live session (#752): one `claude -p` that stays up for the
// whole session and takes each request as a new turn
// (platform's spawnClaudeStream), so the second request doesn't pay for
// starting it and reading the code again. Sealed, as the preview's
// checkout's user, with ronin's plugin (its skill is live-edit) and tools to
// read and edit, nothing else: no Bash, so it runs no command, makes no
// commit and pushes nothing. What it changes is the checkout's files; the
// dev server picks them up.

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
export function liveEnv(base: NodeJS.ProcessEnv, user: Pick<AgentUser, 'home'> | null): NodeJS.ProcessEnv {
  return claudeEnv(base, { [APP_PROCESS_ENV]: '1', ...(user ? { HOME: user.home } : {}) }, true);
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
    default:
      return null;
  }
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

type Turn = { resolve: (r: TurnResult) => void; onStep: (line: string) => void; onEdit: (path: string) => void; started: number; interrupted: boolean };

export class LiveClaude {
  private stream: ClaudeStream | null = null;
  private ended: Promise<void> | null = null;
  private turn: Turn | null = null;
  private exitListeners: Array<(why: string) => void> = [];

  constructor(private readonly opts: LiveClaudeOptions) {}

  get busy(): boolean {
    return this.turn !== null;
  }

  // Starts it; resolves once the process is up. Its config directory lives
  // as long as it does (withClaudeConfig).
  start(): Promise<void> {
    const { opts } = this;
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
      '--tools',
      [...LIVE_TOOLS, 'Skill'].join(','),
      '--strict-mcp-config',
      '--plugin-dir',
      opts.pluginDir,
      '--setting-sources',
      'user',
      ...(opts.model ? ['--model', opts.model] : []),
      ...(opts.effort ? ['--effort', opts.effort] : []),
    ];
    const env = liveEnv(process.env, opts.user);

    return new Promise((resolveStart, rejectStart) => {
      this.ended = withClaudeConfig(opts.account, opts.claudeConfigDir || undefined, opts.user ?? undefined, env, opts.label, async (runEnv) => {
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
      }).catch(rejectStart);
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
    if (!this.turn) return;
    if (event.type === 'assistant') {
      for (const block of event.message?.content ?? []) {
        if (block.type !== 'tool_use') continue;
        const line = stepLine(block.name, block.input ?? {}, this.opts.cwd);
        if (line) this.turn.onStep(line);
        const edited = editedPath(block.name, block.input ?? {}, this.opts.cwd);
        if (edited) this.turn.onEdit(edited);
      }
    } else if (event.type === 'result') {
      const reply = String(event.result ?? '').trim();
      this.finishTurn({
        ok: !event.is_error,
        reply: event.is_error && this.turn.interrupted ? '' : reply,
        ...(typeof event.total_cost_usd === 'number' ? { costUsd: event.total_cost_usd } : {}),
      });
    }
  }

  private finishTurn(r: { ok: boolean; reply: string; costUsd?: number }): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    turn.resolve({ ok: r.ok, reply: r.reply, costUsd: r.costUsd ?? null, durationMs: Date.now() - turn.started, interrupted: turn.interrupted });
  }
}
