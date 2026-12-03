import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { TurnResult } from '@platform/agents/live-claude.js';
import { discard, finish, FinishRefused, keep, pendingFiles, restore, snapshot } from '@platform/git/live-checkout.js';
import type { LiveCheckout, LiveFile, LivePick, LiveRequest, LiveRole } from './types.js';
import { addRequest, updateRequest, updateSession } from './store.js';

// What a live session is while its process runs (#752): its requests, the
// photos to undo them, its pending files, and how it ends. The chat
// (proxy.ts) asks it and listens to it; the dashboard reads what it leaves
// in the database.

// What the chat needs to agent's side: the agent, and the checkout.
export interface LiveAgent {
  readonly busy: boolean;
  ask(text: string, onStep: (line: string) => void, onEdit?: (path: string) => void): Promise<TurnResult>;
  interrupt(): void;
}

// The checkout, as the session works on it: only ever the paths its agent
// wrote — what the dev server makes on its own isn't the session's.
export interface LiveOps {
  snapshot(): Promise<string>;
  restore(tree: string, paths: string[]): Promise<void>;
  pendingFiles(tree: string, touched: Map<string, number[]>): Promise<LiveFile[]>;
  discard(paths: string[]): Promise<void>;
  // The new commit, or the amended one, pushed: its SHA.
  finish(opts: { message: string; amend: boolean; head: string; paths: string[] }): Promise<string>;
  // Closing without finishing: the pending changes to a branch apart.
  keep(opts: { paths: string[]; message: string }): Promise<{ branch: string; sha: string }>;
}

export const keptBranch = (headRef: string) => `${headRef}-vivo`;

export function checkoutOps(c: LiveCheckout, base: string, headRef: string): LiveOps {
  return {
    keep: async ({ paths, message }) => ({ branch: keptBranch(headRef), sha: await keep(c, { base, paths, branch: keptBranch(headRef), message }) }),
    snapshot: () => snapshot(c),
    restore: (tree, paths) => restore(c, tree, paths),
    pendingFiles: (tree, touched) => pendingFiles(c, base, tree, touched),
    discard: (paths) => discard(c, base, paths),
    finish: ({ message, amend, head, paths }) => finish(c, { base, head, headRef, message, amend, paths }),
  };
}

// A line of the conversation that isn't a request: a commit pushed to the
// PR meanwhile, the session about to close.
export interface LiveNotice {
  at: string;
  kind: 'commit' | 'info';
  text: string;
}

export interface LiveView {
  id: string;
  prNumber: number;
  owner: string;
  role: LiveRole;
  branch: string;
  base: string;
  head: string;
  lastCommit: { subject: string; author: string };
  status: 'open' | 'finishing' | 'closed';
  ended: { outcome: string; sha?: string; message?: string; branch?: string; reason?: 'idle' | 'closed' | 'lost'; by?: string } | null;
  // Without activity for a while: when it closes on its own, unless its owner is still there.
  closingAt: string | null;
  working: { n: number; step: string | null; steps: number; startedAt: string } | null;
  requests: LiveRequest[];
  notices: LiveNotice[];
  files: Array<Omit<LiveFile, 'patch'>>;
  costUsd: number;
  // The PR's Archivos in the dashboard, where the pending changes are read.
  filesUrl: string | null;
  // What the code integration calls a change (#611): «pull request», «merge request».
  change: { one: string; the: string };
}

export interface LiveSessionInit {
  id: string;
  prNumber: number;
  owner: string;
  branch: string;
  base: string;
  lastCommit: { subject: string; author: string };
  filesUrl: string | null;
  change: { one: string; the: string };
  // What goes before the first request: the skill to use, and what the
  // workspace adds to it.
  intro: string;
  // The files an earlier session kept and this one took up again: pending
  // from the start, as if a request before the first had written them.
  carried?: string[];
  db: Db | null;
  agent: LiveAgent;
  ops: LiveOps;
}

export interface AskInput {
  text: string;
  pick?: LivePick | null;
  // The page of the app the person is on.
  page?: string;
}

export class LiveSession {
  private readonly requests: LiveRequest[] = [];
  private readonly notices: LiveNotice[] = [];
  // The photo before each request, by its number: what Deshacer goes back to.
  private readonly before = new Map<number, string>();
  // What each request changed.
  private readonly touched = new Map<number, string[]>();
  private files: LiveFile[] = [];
  private head: string;
  private status: LiveView['status'] = 'open';
  private ended: LiveView['ended'] = null;
  private costUsd = 0;
  private agentMs = 0;
  private working: { n: number; step: string | null; startedAt: string } | null = null;
  private readonly listeners = new Set<() => void>();
  private endListeners: Array<(outcome: string) => void> = [];
  // One change to the checkout at a time: a request, an undo, finishing.
  private queue: Promise<unknown> = Promise.resolve();
  // What the agent should know with the next request: the requests the
  // person undid since, which it would otherwise find gone and redo.
  private undone: string[] = [];
  // The owner's last sign of life, and when the session closes for lack of one.
  private lastActive = Date.now();
  private closingAt: number | null = null;

  constructor(private readonly init: LiveSessionInit) {
    this.head = init.base;
    if (init.carried?.length) this.touched.set(0, init.carried);
  }

  // The pending files of what was carried over, once the checkout has them.
  async start(): Promise<void> {
    if (!this.init.carried?.length) return;
    await this.refreshFiles(await this.init.ops.snapshot());
    await this.persist(() => updateSession(this.init.db!, this.init.id, { files: this.files }));
    const n = this.init.carried.length;
    this.notice('info', `${n === 1 ? 'Se retomó un archivo' : `Se retomaron ${n} archivos`} sin guardar de la sesión anterior.`);
  }

  // The owner did something: the session is alive.
  touch(now = Date.now()): void {
    this.lastActive = now;
    if (this.closingAt !== null) {
      this.closingAt = null;
      this.emit();
    }
  }

  // Called now and then: warns `warnMs` after the owner's last sign of life,
  // and closes at `closeMs`, keeping what's pending. A request going on counts as life.
  async checkIdle(now: number, warnMs: number, closeMs: number): Promise<void> {
    if (!this.open) return;
    if (this.working) {
      this.touch(now);
      return;
    }
    const idle = now - this.lastActive;
    if (idle >= closeMs) {
      await this.keep('idle');
      return;
    }
    if (idle >= warnMs && this.closingAt === null) {
      this.closingAt = this.lastActive + closeMs;
      this.emit();
    }
  }

  view(role: LiveRole): LiveView {
    const working = this.working;
    const current = working ? this.requests.find((r) => r.n === working.n) : undefined;

    return {
      id: this.init.id,
      prNumber: this.init.prNumber,
      owner: this.init.owner,
      role,
      branch: this.init.branch,
      base: this.init.base,
      head: this.head,
      lastCommit: this.init.lastCommit,
      status: this.status,
      ended: this.ended,
      closingAt: this.closingAt === null ? null : new Date(this.closingAt).toISOString(),
      working: working ? { n: working.n, step: working.step, steps: current?.steps.length ?? 0, startedAt: working.startedAt } : null,
      requests: this.requests,
      notices: this.notices,
      files: this.files.map(({ patch: _, ...rest }) => rest),
      costUsd: this.costUsd,
      filesUrl: this.init.filesUrl,
      change: this.init.change,
    };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  onEnd(listener: (outcome: string) => void): void {
    this.endListeners.push(listener);
  }

  get open(): boolean {
    return this.status === 'open';
  }

  get busy(): boolean {
    return this.working !== null;
  }

  // A commit pushed to the PR while the session is open: the preview stays
  // where it is, and finishing puts the session's changes on top of it.
  headMoved(sha: string, subject: string): void {
    if (sha === this.head) return;
    this.head = sha;
    this.notice(
      'commit',
      `Commit nuevo en el pull request: ${sha.slice(0, 7)} («${subject}»). La preview sigue con tus cambios; al finalizar van encima del commit nuevo y, si chocan, se avisa antes de subir nada.`,
    );
  }

  notice(kind: LiveNotice['kind'], text: string): void {
    this.notices.push({ at: new Date().toISOString(), kind, text });
    this.emit();
  }

  // A request: answered once the agent is done with it. Refused while
  // another one runs.
  async ask(input: AskInput): Promise<void> {
    const text = input.text.trim();
    if (!this.open) throw new LiveRefused('la sesión ya terminó');
    if (!text) throw new LiveRefused('falta el pedido');
    if (this.working || this.init.agent.busy) throw new LiveRefused('el agente todavía está con el pedido anterior');

    const n = this.requests.length + 1;
    const request: LiveRequest = {
      n,
      text,
      pick: input.pick ?? null,
      status: 'working',
      steps: [],
      reply: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };
    this.requests.push(request);
    this.working = { n, step: null, startedAt: request.startedAt };
    this.emit();
    await this.persist(() => addRequest(this.init.db!, this.init.id, { n, text, pick: request.pick }));

    void this.serial(async () => {
      const before = await this.init.ops.snapshot();
      this.before.set(n, before);
      const edited = new Set<string>();
      this.touched.set(n, []);
      const undone = this.undone.splice(0);
      const text = n === 1 && this.init.intro ? `${this.init.intro}\n\n${prompt(input, undone)}` : prompt(input, undone);
      const result = await this.init.agent.ask(
        text,
        (line) => {
          request.steps.push(line);
          if (this.working) this.working.step = line;
          this.emit();
        },
        (path) => {
          edited.add(path);
          this.touched.set(n, [...edited]);
        },
      );
      const after = await this.init.ops.snapshot().catch(() => before);
      request.status = result.interrupted ? 'stopped' : result.ok ? 'done' : 'failed';
      request.reply = result.interrupted ? null : result.reply || null;
      request.endedAt = new Date().toISOString();
      if (result.costUsd !== null) this.costUsd = Math.max(this.costUsd, result.costUsd);
      this.agentMs += result.durationMs;
      this.working = null;
      this.touch();
      await this.refreshFiles(after);
      await this.persist(() => updateRequest(this.init.db!, this.init.id, n, { status: request.status, steps: request.steps, reply: request.reply }));
      await this.persist(() =>
        updateSession(this.init.db!, this.init.id, {
          requests: this.requests.length,
          costUsd: this.costUsd,
          agentMs: this.agentMs,
          files: this.files,
          active: true,
        }),
      );
      this.emit();
    });
  }

  stop(): void {
    if (this.working) this.init.agent.interrupt();
  }

  // Back to before the last request that left changes; only that one.
  async undo(): Promise<void> {
    if (!this.open) throw new LiveRefused('la sesión ya terminó');
    if (this.working) throw new LiveRefused('espera a que termine el pedido en curso');
    const last = [...this.requests].reverse().find((r) => r.status !== 'undone' && this.before.has(r.n));
    if (!last) throw new LiveRefused('no hay un pedido para deshacer');

    await this.serial(async () => {
      const tree = this.before.get(last.n)!;
      await this.init.ops.restore(tree, this.touched.get(last.n) ?? []);
      last.status = 'undone';
      this.undone.push(last.text);
      this.before.delete(last.n);
      this.touched.delete(last.n);
      await this.refreshFiles(tree);
      await this.persist(() => updateRequest(this.init.db!, this.init.id, last.n, { status: 'undone' }));
      await this.persist(() => updateSession(this.init.db!, this.init.id, { files: this.files, active: true }));
      this.emit();
    });
  }

  // The session's changes on the PR, as a new commit or by correcting the
  // last one, and the session ends. With nothing pending it just ends.
  async finish(opts: { message: string; amend: boolean }): Promise<void> {
    if (!this.open) throw new LiveRefused('la sesión ya terminó');
    if (this.working) throw new LiveRefused('espera a que termine el pedido en curso');
    const message = opts.message.trim();
    if (this.files.length > 0 && !message) throw new LiveRefused('falta el mensaje del commit');

    this.status = 'finishing';
    this.emit();
    await this.serial(async () => {
      if (this.files.length === 0) {
        this.end({ outcome: 'empty' });
        return;
      }
      try {
        const sha = await this.init.ops.finish({ message, amend: opts.amend, head: this.head, paths: this.paths() });
        await this.persist(() => updateSession(this.init.db!, this.init.id, { commitSha: sha }));
        this.end({ outcome: opts.amend ? 'amended' : 'committed', sha });
      } catch (error) {
        this.status = 'open';
        const why = error instanceof FinishRefused ? error.message : `no se pudo subir el commit: ${(error as Error).message.split('\n')[0]}`;
        log.error(`sesión en vivo ${this.init.id}: no se pudo finalizar`, error);
        this.emit();
        throw new LiveRefused(why);
      }
    });
  }

  async discard(): Promise<void> {
    if (!this.open) throw new LiveRefused('la sesión ya terminó');
    if (this.working) this.init.agent.interrupt();
    this.status = 'finishing';
    this.emit();
    await this.serial(async () => {
      await this.init.ops.discard(this.paths());
      this.files = [];
      this.end({ outcome: 'discarded' });
    });
  }

  // Closes it without finishing: for inactivity, by an administrator, or
  // because its process is going. What's pending goes to a branch apart,
  // for its owner to take up again, apply or discard from the dashboard.
  async keep(reason: 'idle' | 'closed' | 'lost', by?: string): Promise<void> {
    if (this.status === 'closed') return;
    if (this.working) this.init.agent.interrupt();
    this.status = 'finishing';
    this.emit();
    await this.serial(async () => {
      const paths = this.paths();
      if (this.files.length === 0 || paths.length === 0) {
        this.end({ outcome: 'empty', reason, ...(by ? { by } : {}) });
        return;
      }
      const asked = this.requests.filter((r) => r.status === 'done' || r.status === 'stopped').map((r) => `- ${r.text.split('\n')[0]}`);
      const message = [`Cambios sin guardar de la sesión en vivo de ${this.init.owner}`, '', ...asked].join('\n');
      try {
        const kept = await this.init.ops.keep({ paths, message });
        this.files = [];
        this.end({ outcome: 'kept', branch: kept.branch, sha: kept.sha, reason, ...(by ? { by } : {}) });
      } catch (error) {
        log.error(`sesión en vivo ${this.init.id}: no se pudieron guardar los cambios aparte`, error);
        this.end({ outcome: 'lost', reason, message: `no se pudieron guardar los cambios en una rama aparte: ${(error as Error).message.split('\n')[0]}` });
      }
    });
  }

  // Ended from outside without a chance to keep anything (the agent died).
  // What's pending stays in the checkout, for the next session to keep.
  lost(why: string): void {
    if (this.status === 'closed') return;
    this.end({ outcome: 'lost', reason: 'lost', message: why });
  }

  private end(ended: NonNullable<LiveView['ended']>): void {
    this.status = 'closed';
    this.ended = ended;
    this.working = null;
    this.emit();
    for (const listener of this.endListeners) listener(ended.outcome);
  }

  // Every path the session's agent wrote, in any request still standing.
  private paths(): string[] {
    return [...new Set([...this.touched.values()].flat())];
  }

  private async refreshFiles(tree: string): Promise<void> {
    const byPath = new Map<string, number[]>();
    for (const [n, paths] of this.touched) for (const path of paths) byPath.set(path, [...(byPath.get(path) ?? []), n]);
    this.files = await this.init.ops.pendingFiles(tree, byPath).catch((error) => {
      log.error(`sesión en vivo ${this.init.id}: no se pudieron leer los cambios`, error);
      return this.files;
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});

    return run;
  }

  private async persist(fn: () => Promise<void>): Promise<void> {
    if (!this.init.db) return;
    await fn().catch((error) => log.error(`sesión en vivo ${this.init.id}: no se pudo guardar`, error));
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export class LiveRefused extends Error {}

// What the agent gets for one request: the words, and where the person is
// pointing, as data; and the requests the person undid since the last one.
export function prompt(input: AskInput, undone: string[] = []): string {
  const lines: string[] = [];
  if (undone.length) {
    lines.push('The person undid your changes for these earlier requests: their files are back as they were before. Do not redo them unless asked.');
    for (const text of undone) lines.push(`- ${text.split('\n')[0]}`);
    lines.push('');
  }
  lines.push(`Request: ${input.text.trim()}`);
  if (input.page) lines.push(`Page the person is on: ${input.page}`);
  const pick = input.pick;
  if (pick) {
    lines.push('Element the person pointed at:');
    lines.push(`- ${pick.label}`);
    if (pick.selector) lines.push(`- selector: ${pick.selector}`);
    if (pick.component) lines.push(`- component: ${pick.component}`);
    if (pick.file) lines.push(`- source: ${pick.file}`);
  }

  return lines.join('\n');
}
