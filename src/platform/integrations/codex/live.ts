import { relative } from 'node:path';
import { log } from '@platform/logger.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { declinedStep, failedStep, ranStep, textStep } from '@platform/agents/live-steps.js';
import type { LiveAgent, LiveAgentOptions, TurnHooks, TurnResult } from '../contract/agent.js';
import { withCodexHome, CodexLoginMissingError } from './home.js';
import { CODEX_LIMIT_PATTERN, CODEX_LOGIN_PATTERN, codexEnv, codexLimitReset, spawnCodexProcess, type CodexChild } from './process.js';
import { codexRateLimitsOf, recordCodexLimit, recordCodexUsage } from './quota.js';
import { commandDecision, innerCommand } from './commands.js';

export { allowedCommand, commandDecision, innerCommand } from './commands.js';

// Codex's LiveAgent (#921): one `codex app-server` that stays up for the
// whole session, spoken to in JSON-RPC over stdio: a thread (started,
// resumed or forked), and a turn for each message.
//
// What it may do is decided here, not by codex's sandbox (which needs
// namespaces a container may not give it): it runs without one and asks
// before anything that isn't a known read-only command ("untrusted"), and
// ronin answers. It may read and search; change files (a patch) only with
// access 'edit', inside its checkout; and run a command only when it's one
// of `commands` (`ronin-act …`), alone. Everything else is declined.

export interface LiveCodexOptions extends LiveAgentOptions {
  command: string;
  account: string;
  codexHome: string;
  // A turn that found the account without a login (agent-login.ts).
  onLoginLost?: () => void;
  // Its model as codex names it, read when it starts (#1048): a size of
  // ronin's turns into one of the account's. Without it, `model` as it is.
  resolveModel?: () => Promise<string | undefined>;
}

const CLIENT = { name: 'ronin', title: 'ronin', version: '1' };

// A step in the words the chat shows, for a command codex runs.
export function commandStep(item: any, cwd: string): string | null {
  const path = (p: unknown) => {
    const value = String(p ?? '');
    return value.startsWith('/') ? relative(cwd, value) || '.' : value;
  };
  const actions: any[] = item?.commandActions ?? [];
  const first = actions[0];
  if (first?.type === 'read') return `Leyó ${path(first.path)}`;
  if (first?.type === 'search') return `Buscó «${String(first.query ?? '')}»${first.path ? ` en ${path(first.path)}` : ''}`;
  if (first?.type === 'listFiles') return `Buscó archivos${first.path ? ` en ${path(first.path)}` : ''}`;

  return ranStep(innerCommand(String(item?.command ?? '')));
}

// A command that ended badly, as a step (#1124): declined, or failed with
// its output's last line. Null for one that went well.
export function commandEndStep(item: any): string | null {
  const command = innerCommand(String(item?.command ?? ''));
  if (item?.status === 'declined') return declinedStep(command);
  const failed = item?.status === 'failed' || (typeof item?.exitCode === 'number' && item.exitCode !== 0);
  if (!failed) return null;

  const output = String(item?.aggregatedOutput ?? '');

  return failedStep(command, output.trim() || (typeof item?.exitCode === 'number' ? `código de salida ${item.exitCode}` : ''));
}

// A step for a tool codex calls on its own: a search on the web, or an MCP server's tool.
export function toolStep(item: any): string | null {
  if (item?.type === 'webSearch') return item.query ? `Buscó en internet «${String(item.query)}»` : 'Buscó en internet';
  if (item?.type === 'mcpToolCall') return `Usó ${String(item.tool ?? 'una herramienta')}${item.server ? ` de ${String(item.server)}` : ''}`;
  if (item?.type === 'imageView') return 'Miró una imagen';

  return null;
}

// What the turn wrote so far: its earlier messages, then the one under way.
const joined = (...texts: string[]) =>
  texts
    .map((t) => t.trim())
    .filter(Boolean)
    .join('\n\n');

// The files a patch changes, relative to the checkout; none outside it.
export function patchPaths(changes: any[], cwd: string): string[] {
  return (changes ?? [])
    .map((c) => String(c?.path ?? ''))
    .map((p) => (p.startsWith('/') ? relative(cwd, p) : p))
    .filter((p) => p && !p.startsWith('..'));
}

type Turn = {
  id: string | null;
  resolve: (r: TurnResult) => void;
  onStep: (line: string) => void;
  onEdit: (path: string) => void;
  hooks: TurnHooks;
  started: number;
  interrupted: boolean;
  reply: string;
  error: string;
  // The message under way (by item), its text so far, and what the turn said before it (#958).
  message: string | null;
  text: string;
  said: string;
};

export class LiveCodex implements LiveAgent {
  private child: CodexChild | null = null;
  private ended: Promise<void> | null = null;
  private turn: Turn | null = null;
  private exitListeners: Array<(why: string) => void> = [];
  private thread: string | null;
  private model: string | undefined;
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  // The changes each patch it asked for, by item: what the approval decides on.
  private patches = new Map<string, any[]>();

  constructor(private readonly opts: LiveCodexOptions) {
    this.thread = opts.resume ?? null;
    this.model = opts.model;
  }

  get sessionId(): string | null {
    return this.thread;
  }

  get busy(): boolean {
    return this.turn !== null;
  }

  start(): Promise<void> {
    const { opts } = this;

    return new Promise((resolveStart, rejectStart) => {
      this.ended = withCodexHome(
        {
          account: opts.account,
          home: opts.codexHome,
          ...(opts.user ? { runAs: opts.user } : {}),
          label: opts.label,
          setup: { sandbox: 'danger-full-access', ...(opts.effort ? { effort: opts.effort } : {}), pluginDir: opts.pluginDir },
          ...(opts.configDir ? { keep: { dir: opts.configDir } } : {}),
        },
        async (codexHome) => {
          const env = codexEnv(
            process.env,
            { ...(opts.env ?? {}), [APP_PROCESS_ENV]: '1', ...(opts.user ? { HOME: opts.user.home } : {}), CODEX_HOME: codexHome },
            true,
          );
          let exited!: () => void;
          const gone = new Promise<void>((done) => {
            exited = done;
          });
          try {
            await this.spawn(env, exited);
            await this.openThread();
          } catch (error) {
            // Up but without a thread: it goes. One that never started has nothing to wait for.
            const child = this.child;
            child?.kill('SIGTERM');
            if (error instanceof CodexLoginMissingError) this.opts.onLoginLost?.();
            rejectStart(error);
            if (child) await gone;
            return;
          }
          resolveStart();
          await gone;
        },
      ).catch(rejectStart);
    });
  }

  onExit(listener: (why: string) => void): void {
    this.exitListeners.push(listener);
  }

  // `hooks.onText`: its text as it comes (partialText), like Claude's (#958).
  // It has no tell or follow: app-server takes a message only as a new turn.
  ask(text: string, onStep: (line: string) => void, onEdit: (path: string) => void = () => {}, hooks: TurnHooks = {}): Promise<TurnResult> {
    const refused = (reply: string) => Promise.resolve({ ok: false, reply, costUsd: null, durationMs: 0, interrupted: false });
    if (!this.child || !this.thread) return refused('el agente de la sesión no está corriendo');
    if (this.turn) return refused('el agente todavía está con el pedido anterior');

    return new Promise((resolve) => {
      const turn: Turn = {
        id: null,
        resolve,
        onStep,
        onEdit,
        hooks,
        started: Date.now(),
        interrupted: false,
        reply: '',
        error: '',
        message: null,
        text: '',
        said: '',
      };
      this.turn = turn;
      this.call('turn/start', {
        threadId: this.thread,
        input: [{ type: 'text', text, text_elements: [] }],
        ...(this.model ? { model: this.model } : {}),
        ...(this.opts.effort ? { effort: this.opts.effort } : {}),
      }).then(
        (result) => {
          if (this.turn === turn) turn.id ??= result?.turn?.id ?? null;
        },
        (error: Error) => this.finishTurn({ ok: false, reply: error.message }),
      );
    });
  }

  interrupt(): void {
    const turn = this.turn;
    if (!turn || !this.thread || !turn.id) return;

    turn.interrupted = true;
    void this.call('turn/interrupt', { threadId: this.thread, turnId: turn.id }).catch(() => {});
  }

  async stop(graceMs = 5_000): Promise<void> {
    const child = this.child;
    if (child) {
      const closed = new Promise<void>((done) => child.once('close', () => done()));
      child.stdin.end();
      const kill = setTimeout(() => child.kill('SIGTERM'), graceMs);
      await closed;
      clearTimeout(kill);
    }
    await this.ended;
  }

  private spawn(env: NodeJS.ProcessEnv, exited: () => void): Promise<void> {
    const { opts } = this;

    return new Promise((resolve, reject) => {
      const child = spawnCodexProcess(opts.command, ['app-server'], {
        cwd: opts.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(opts.user ? { uid: opts.user.uid, gid: opts.user.gid } : {}),
      });
      let buffer = '';
      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) this.handleLine(line);
      });
      child.stderr.on('data', (chunk: Buffer) => log.info(`[${opts.label}] ${chunk.toString().trim()}`));
      child.stdin.on('error', () => {});
      child.once('error', reject);
      child.once('close', (code) => {
        const why = `codex terminó (código ${code ?? '?'})`;
        this.child = null;
        for (const { reject: fail } of this.pending.values()) fail(new Error(why));
        this.pending.clear();
        this.finishTurn({ ok: false, reply: why });
        for (const listener of this.exitListeners) listener(why);
        exited();
      });
      child.once('spawn', () => {
        this.child = child;
        if (child.pid !== undefined) opts.onSpawn?.(child.pid);
        resolve();
      });
    });
  }

  private async openThread(): Promise<void> {
    await this.call('initialize', { clientInfo: CLIENT, capabilities: null });
    this.send({ method: 'initialized' });

    const { opts } = this;
    if (opts.resolveModel) this.model = await opts.resolveModel();
    const settings = { cwd: opts.cwd, approvalPolicy: 'untrusted', sandbox: 'danger-full-access', ...(this.model ? { model: this.model } : {}) };
    const result = opts.resume
      ? await this.call(opts.fork ? 'thread/fork' : 'thread/resume', { threadId: opts.resume, ...settings, excludeTurns: true })
      : await this.call('thread/start', settings);
    const id = result?.thread?.id;
    if (typeof id !== 'string') throw new Error('codex no abrió la conversación');

    this.thread = id;
  }

  private send(message: unknown): void {
    if (this.child?.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private call(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId;

    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('codex no está corriendo'));

      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  private handleLine(line: string): void {
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      log.info(`[${this.opts.label}] ${line}`);
      return;
    }
    // A response to one of ronin's calls.
    if (message.id !== undefined && message.method === undefined) {
      const waiting = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) waiting?.reject(new Error(String(message.error.message ?? 'codex respondió con un error')));
      else waiting?.resolve(message.result);
      return;
    }
    // A request of codex's: an approval.
    if (message.id !== undefined) {
      this.send({ id: message.id, result: this.answer(message.method, message.params) });
      return;
    }
    this.notice(message.method, message.params ?? {});
  }

  private answer(method: string, params: any): unknown {
    const { opts } = this;
    if (method === 'item/commandExecution/requestApproval') {
      const decision = commandDecision(params, opts.commands ?? []);
      if (decision === 'decline') log.info(`[${opts.label}] no se deja correr: ${String(params?.command ?? '')}`);
      return { decision };
    }
    if (method === 'item/fileChange/requestApproval') {
      const changes = this.patches.get(String(params?.itemId)) ?? [];
      const inside = changes.length > 0 && patchPaths(changes, opts.cwd).length === changes.length;
      return { decision: opts.access === 'edit' && inside ? 'accept' : 'decline' };
    }
    if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };

    return { decision: 'decline' };
  }

  private notice(method: string, params: any): void {
    const turn = this.turn;
    const item = params.item;
    if (method === 'item/started' && item?.type === 'fileChange') this.patches.set(String(item.id), item.changes ?? []);
    // The account's windows, as OpenAI gave them with a response (#1004).
    if (method === 'account/rateLimits/updated') {
      const limits = codexRateLimitsOf(params.rateLimits);
      if (limits) void recordCodexUsage(this.opts.account, limits, 'codex-app-server', { sparse: true });
    }
    if (!turn) return;
    if (method === 'turn/started' && params.turn?.id) turn.id ??= params.turn.id;

    if (method === 'item/agentMessage/delta') this.delta(turn, String(params.itemId ?? ''), String(params.delta ?? ''));
    else if (method === 'item/started' && item?.type === 'commandExecution') {
      const step = commandStep(item, this.opts.cwd);
      if (step) turn.onStep(step);
    } else if (method === 'item/completed' && item?.type === 'commandExecution') {
      const step = commandEndStep(item);
      if (step) turn.onStep(step);
    } else if (method === 'item/started' && toolStep(item)) turn.onStep(toolStep(item)!);
    else if (method === 'item/completed' && item?.type === 'fileChange' && item.status !== 'failed' && item.status !== 'declined') {
      for (const path of patchPaths(item.changes, this.opts.cwd)) {
        turn.onStep(`Editó ${path}`);
        turn.onEdit(path);
      }
    } else if (method === 'item/completed' && item?.type === 'agentMessage') {
      turn.reply = String(item.text ?? '');
      // Its text as it came says it already (partialText): not a step too.
      if (this.opts.textSteps && !this.opts.partialText) {
        const said = textStep(turn.reply);
        if (said) turn.onStep(said);
      }
    } else if (method === 'item/started' && item?.type === 'reasoning' && this.opts.textSteps) turn.onStep('Pensando');
    else if (method === 'error' && params.willRetry === false) turn.error = String(params.error?.message ?? '');
    else if (method === 'turn/completed') {
      const done = params.turn ?? {};
      const error = String(done.error?.message ?? turn.error ?? '');
      const ok = done.status === 'completed';
      if (!ok && (done.error?.codexErrorInfo === 'usageLimitExceeded' || CODEX_LIMIT_PATTERN.test(error))) {
        void recordCodexLimit(this.opts.account, codexLimitReset(error));
      } else if (!ok && (done.error?.codexErrorInfo === 'unauthorized' || CODEX_LOGIN_PATTERN.test(error))) this.opts.onLoginLost?.();
      this.finishTurn({ ok, reply: ok ? turn.reply.trim() : turn.interrupted ? '' : error || turn.reply.trim() });
    }
  }

  // A piece of a message: a new message goes after what it said before, so the turn's text only grows.
  private delta(turn: Turn, itemId: string, delta: string): void {
    if (!this.opts.partialText || !delta) return;

    if (turn.message !== itemId) {
      turn.said = joined(turn.said, turn.text);
      turn.text = '';
      turn.message = itemId;
    }
    turn.text += delta;
    turn.hooks.onText?.(joined(turn.said, turn.text));
  }

  private finishTurn(r: { ok: boolean; reply: string }): void {
    const turn = this.turn;
    if (!turn) return;

    this.turn = null;
    turn.resolve({ ok: r.ok, reply: r.reply, costUsd: null, durationMs: Date.now() - turn.started, interrupted: turn.interrupted });
  }
}
