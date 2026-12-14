import type { Db } from '@platform/db/db.js';
import { ensureCompanion } from '@domains/review/companion/launch.js';
import { askChange, askChangeAction, ChangeRefused, listChanges } from '@domains/review/companion/changes-store.js';
import { stampCompanion } from '@domains/review/companion/store.js';
import type { ChangesView, PrChange } from '@domains/review/companion/types.js';
import type { LiveFile } from '@platform/git/live-checkout.js';
import type { LivePick, LiveRequest, LiveRole } from './types.js';

// The chat over a preview (#752), on the PR's companion (#898, part 6b),
// there whenever the preview is up (part 6c). It has no agent of its own:
// what someone who can write to the repository asks goes to the companion
// as a change (pr_changes), made in the PR's workshop, which the preview
// runs from; undoing, sending and discarding are the companion's actions on
// those changes, with its rules (one person at a time with changes not
// sent). The chat shows the changes of the round, read from the database
// every POLL_MS. They're the PR's, in the tablero too, until they're sent,
// discarded, or kept apart after an hour.

const POLL_MS = 2000;
// The companion stays up while someone looks (watched_at): the chat counts.
const WATCH_MS = 60_000;

export class LiveRefused extends Error {}

// A line of the conversation that isn't a request: changes sent, discarded
// or kept apart, an action that failed.
export interface LiveNotice {
  at: string;
  kind: 'commit' | 'info';
  text: string;
}

// Who looks at the chat: whoever entered from the dashboard. 'owner' can
// ask for changes (writes to the repository); 'viewer' only watches.
export interface ChatViewer {
  login: string;
  role: LiveRole;
}

export interface LiveView {
  id: string;
  prNumber: number;
  // Who looks: the chat speaks to them.
  owner: string;
  role: LiveRole;
  branch: string;
  base: string;
  head: string;
  lastCommit: { subject: string; author: string };
  status: 'open' | 'closed';
  // The preview went (paused, taken down) or the chat's process stopped.
  ended: { outcome: string; message?: string } | null;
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
  // The tablero writes them too: the chat follows whoever has them.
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
  keep: (branch) => `ronin necesitó el taller: los cambios sin enviar quedaron en la rama ${branch ?? 'aparte'}.`,
};

export class ChatRelay {
  private changes: ChangesView = { changes: [], actions: [], owner: null, kept: null };
  private shown = '';
  private status: LiveView['status'] = 'open';
  private ended: LiveView['ended'] = null;
  private readonly listeners = new Set<() => void>();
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

  view(viewer: ChatViewer): LiveView {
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
      owner: viewer.login,
      role: viewer.role,
      branch: this.init.branch,
      base: this.init.head,
      head: this.init.head,
      lastCommit: this.init.lastCommit,
      status: this.status,
      ended: this.ended,
      working:
        going >= 0 ? { n: going + 1, step: changes[going]!.status === 'pending' ? 'en cola' : null, steps: 0, startedAt: changes[going]!.askedAt } : null,
      requests,
      notices: this.notices(),
      files: [...files].map(([path, ns]) => ({ path, status: 'modified' as const, additions: 0, deletions: 0, requests: ns })),
      costUsd: 0,
      filesUrl: this.init.filesUrl,
      change: this.init.change,
      heldBy: owner && owner.toLowerCase() !== viewer.login.toLowerCase() ? owner : null,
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

  get open(): boolean {
    return this.status === 'open';
  }

  async ask(input: AskInput, by: string): Promise<void> {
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
        by,
      );
      await ensureCompanion(this.init.db, { repo: this.init.repo, pr: this.init.prNumber });
    });
    await this.refresh();
  }

  undo(by: string): Promise<void> {
    return this.act('undo', by);
  }

  finish(opts: { message: string }, by: string): Promise<void> {
    const done = round(this.changes).filter((c) => c.status === 'done');
    const message = opts.message.trim() || (done.length === 1 ? (done[0]!.subject ?? done[0]!.request) : 'Cambios pedidos desde la preview');

    return this.act('send', by, message);
  }

  discard(by: string): Promise<void> {
    return this.act('discard', by);
  }

  // The preview went, or the process stops: the chat says so and takes
  // nothing more. The changes stay as they are, the PR's.
  end(message: string): void {
    if (this.status === 'closed') return;

    this.ended = { outcome: 'closed', message };
    this.status = 'closed';
    this.stopTimers();
    this.emit();
  }

  stopTimers(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  private async act(action: 'send' | 'discard' | 'undo', by: string, message?: string): Promise<void> {
    if (!this.open) throw new LiveRefused('el chat ya se cerró');

    await this.refused(async () => {
      await askChangeAction(this.init.db, this.init.repo, this.init.prNumber, action, by, action === 'send' ? { how: { squash: message ?? '' } } : {});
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
