import type { Db } from '@platform/db/db.js';
import { ensureCompanion } from '@domains/review/companion/launch.js';
import { askChange, askChangeAction, ChangeRefused, listChanges } from '@domains/review/companion/changes-store.js';
import { stampCompanion } from '@domains/review/companion/store.js';
import type { ChangesView, PrChange } from '@domains/review/companion/types.js';
import type { LiveFile } from '@platform/git/live-checkout.js';
import type { LivePick, LiveRequest, LiveRole } from './types.js';

// The chat over a preview (#752), on the PR's companion (#898, part 6b):
// it has no agent of its own any more. What its owner asks goes to the
// companion as a change (pr_changes), made in the PR's workshop, which the
// preview runs from; undoing, sending and discarding are the companion's
// actions on those changes. The chat shows the changes of the round, read
// from the database every POLL_MS. Closing the chat leaves them as they
// are: they're the PR's, in the tablero too, until they're sent,
// discarded, or kept apart after an hour.

const POLL_MS = 2000;
// The companion stays up while someone looks (watched_at): the chat counts.
const WATCH_MS = 60_000;

export class LiveRefused extends Error {}

// A line of the conversation that isn't a request: changes sent, discarded
// or kept apart, an action that failed, the chat about to close.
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
  ended: { outcome: string; reason?: 'idle' | 'closed' | 'lost'; by?: string; message?: string } | null;
  // Without activity for a while: when it closes on its own, unless its owner is still there.
  closingAt: string | null;
  working: { n: number; step: string | null; steps: number; startedAt: string } | null;
  requests: LiveRequest[];
  notices: LiveNotice[];
  files: Array<Omit<LiveFile, 'patch'>>;
  costUsd: number;
  // The PR's Archivos in the dashboard, where the changes are too.
  filesUrl: string | null;
  // What the code integration calls a change (#611): «pull request», «merge request».
  change: { one: string; the: string };
  // Someone else has changes not sent on the PR: only they ask for more.
  heldBy: string | null;
}

export interface AskInput {
  text: string;
  pick?: LivePick | null;
  // The page of the app the person is on.
  page?: string;
}

export interface ChatInit {
  id: string;
  repo: string;
  prNumber: number;
  owner: string;
  branch: string;
  head: string;
  lastCommit: { subject: string; author: string };
  filesUrl: string | null;
  change: { one: string; the: string };
  db: Db;
}

const STATUS: Record<PrChange['status'], LiveRequest['status']> = {
  pending: 'working',
  working: 'working',
  done: 'done',
  nothing: 'done',
  failed: 'failed',
  undone: 'undone',
  sent: 'done',
  discarded: 'undone',
  kept: 'done',
};

// The round the chat shows: the changes since the last ones sent,
// discarded or kept apart.
function round(view: ChangesView): PrChange[] {
  let from = 0;
  view.changes.forEach((c, i) => {
    if (c.status === 'sent' || c.status === 'discarded' || c.status === 'kept') from = i + 1;
  });

  return view.changes.slice(from);
}

const NOTICE: Record<string, (result: string | null) => string> = {
  send: (sha) => `Cambios enviados al pull request${sha ? `: ${sha.slice(0, 7)}` : ''}. Ahora siguen la review interna y el CI.`,
  discard: () => 'Cambios descartados: el taller volvió al commit del pull request.',
  keep: (branch) => `Nadie los envió en una hora: los cambios quedaron en la rama ${branch ?? 'aparte'}.`,
};

export class ChatRelay {
  private changes: ChangesView = { changes: [], actions: [], owner: null, keepsAt: null };
  private shown = '';
  private status: LiveView['status'] = 'open';
  private ended: LiveView['ended'] = null;
  private readonly listeners = new Set<() => void>();
  private endListeners: Array<(outcome: string) => void> = [];
  private lastActive = Date.now();
  private closingAt: number | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly init: ChatInit) {}

  async start(): Promise<void> {
    await this.refresh();
    this.timers.push(setInterval(() => void this.refresh().catch(() => {}), POLL_MS));
    const watch = () => void stampCompanion(this.init.db, this.init.repo, this.init.prNumber, 'watched_at').catch(() => {});
    watch();
    this.timers.push(setInterval(watch, WATCH_MS));
  }

  private async refresh(): Promise<void> {
    this.changes = await listChanges(this.init.db, this.init.repo, this.init.prNumber);
    const now = JSON.stringify(this.changes);
    if (now === this.shown) return;

    this.shown = now;
    this.emit();
  }

  touch(now = Date.now()): void {
    this.lastActive = now;
    if (this.closingAt === null) return;

    this.closingAt = null;
    this.emit();
  }

  // Without a sign of life from its owner: a warning, and then it closes.
  checkIdle(now: number, warnMs: number, closeMs: number): void {
    if (this.status !== 'open') return;

    const idle = now - this.lastActive;
    if (idle >= closeMs) return this.close('idle');
    if (idle >= warnMs && this.closingAt === null) {
      this.closingAt = this.lastActive + closeMs;
      this.emit();
    }
  }

  view(role: LiveRole): LiveView {
    const changes = round(this.changes);
    const requests: LiveRequest[] = changes.map((c, i) => ({
      n: i + 1,
      text: c.request,
      pick: c.pick,
      status: STATUS[c.status],
      steps: [],
      reply: c.status === 'failed' ? (c.error ?? null) : c.reply,
      startedAt: c.askedAt,
      endedAt: STATUS[c.status] === 'working' ? null : c.askedAt,
    }));
    const going = changes.findIndex((c) => c.status === 'pending' || c.status === 'working');
    const files = new Map<string, number[]>();
    changes.forEach((c, i) => {
      if (c.status === 'done') for (const path of c.files) files.set(path, [...(files.get(path) ?? []), i + 1]);
    });
    const owner = this.changes.owner;

    return {
      id: this.init.id,
      prNumber: this.init.prNumber,
      owner: this.init.owner,
      role,
      branch: this.init.branch,
      base: this.init.head,
      head: this.init.head,
      lastCommit: this.init.lastCommit,
      status: this.status,
      ended: this.ended,
      closingAt: this.closingAt === null ? null : new Date(this.closingAt).toISOString(),
      working:
        going >= 0 ? { n: going + 1, step: changes[going]!.status === 'pending' ? 'en cola' : null, steps: 0, startedAt: changes[going]!.askedAt } : null,
      requests,
      notices: this.notices(),
      files: [...files].map(([path, ns]) => ({ path, status: 'modified' as const, additions: 0, deletions: 0, requests: ns })),
      costUsd: 0,
      filesUrl: this.init.filesUrl,
      change: this.init.change,
      heldBy: owner && owner !== this.init.owner ? owner : null,
    };
  }

  // The last action on the changes, done or failed: a line in the chat,
  // unless a new round started after it.
  private notices(): LiveNotice[] {
    const last = this.changes.actions[0];
    if (!last || last.status === 'pending' || last.status === 'running') return [];
    const first = round(this.changes)[0];
    if (first && first.askedAt > last.askedAt) return [];
    if (last.status === 'failed') return [{ at: last.askedAt, kind: 'info', text: `No se pudo: ${last.error ?? 'el compañero no respondió'}.` }];

    const say = NOTICE[last.action];

    return say ? [{ at: last.askedAt, kind: last.action === 'send' ? 'commit' : 'info', text: say(last.result) }] : [];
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

  async ask(input: AskInput): Promise<void> {
    const text = input.text.trim();
    if (!this.open) throw new LiveRefused('el chat ya se cerró');
    if (!text) throw new LiveRefused('falta el pedido');
    if (round(this.changes).some((c) => c.status === 'pending' || c.status === 'working')) throw new LiveRefused('ronin todavía está con el pedido anterior');

    await this.refused(async () => {
      await askChange(
        this.init.db,
        {
          repo: this.init.repo,
          pr: this.init.prNumber,
          headSha: this.init.head,
          path: null,
          from: null,
          to: null,
          quote: '',
          request: text,
          page: input.page ?? null,
          pick: input.pick ?? null,
        },
        this.init.owner,
      );
      await ensureCompanion(this.init.db, { repo: this.init.repo, pr: this.init.prNumber });
    });
    await this.refresh();
  }

  // A change can't be stopped halfway from here: the companion makes it whole.
  stop(): void {}

  undo(): Promise<void> {
    return this.act('undo');
  }

  finish(opts: { message: string }): Promise<void> {
    const done = round(this.changes).filter((c) => c.status === 'done');
    const message = opts.message.trim() || (done.length === 1 ? (done[0]!.subject ?? done[0]!.request) : 'Cambios pedidos desde la preview');

    return this.act('send', message);
  }

  discard(): Promise<void> {
    return this.act('discard');
  }

  // The chat closes; the changes stay as they are, the PR's.
  async keep(reason: 'idle' | 'closed' | 'lost', by?: string): Promise<void> {
    this.close(reason, by);
  }

  lost(why: string): void {
    if (this.status === 'closed') return;

    this.ended = { outcome: 'lost', reason: 'lost', message: why };
    this.end();
  }

  stopTimers(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  private close(reason: 'idle' | 'closed' | 'lost', by?: string): void {
    if (this.status === 'closed') return;

    this.ended = { outcome: 'empty', reason, ...(by ? { by } : {}) };
    this.end();
  }

  private end(): void {
    this.status = 'closed';
    this.stopTimers();
    this.emit();
    for (const listener of this.endListeners) listener(this.ended?.outcome ?? 'lost');
  }

  private async act(action: 'send' | 'discard' | 'undo', message?: string): Promise<void> {
    if (!this.open) throw new LiveRefused('el chat ya se cerró');

    await this.refused(async () => {
      await askChangeAction(this.init.db, this.init.repo, this.init.prNumber, action, this.init.owner, { ...(message ? { message } : {}), squash: true });
      await ensureCompanion(this.init.db, { repo: this.init.repo, pr: this.init.prNumber });
    });
    await this.refresh();
  }

  private async refused(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      if (error instanceof ChangeRefused) throw new LiveRefused(error.message);
      throw error;
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
