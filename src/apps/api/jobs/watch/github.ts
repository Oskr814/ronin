import { log } from '@platform/logger.js';
import type { LiveEvent } from '@platform/events/bus.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { NOTHING_SEEN, type ChangeProbe, type ChangeSeen, type ListProbe } from '@platform/integrations/github/probe.js';
import type { OpenChange } from '@domains/model/watched.js';
import { SLOW_MS, VIEWED_MS, nextLook, type Viewed } from './cadence.js';

// What changes on GitHub outside ronin (#503, #1293), asked for with the
// cheap probes of platform/integrations/github/probe.ts, each when it's
// likely to have moved (cadence.ts):
//
// - Each repository's list (its issues and pull requests, whoever opened
//   them): every 30 s with the dashboard open, every minute while a work of
//   it waits for something, every 10 when neither.
// - Each open pull request of the model, until it merges or closes: its
//   review, its merge, its conflicts and its checks.
//
// What moved is told to the dashboard (`github`, with its numbers), which
// reads it whole; and what the planner waits for queues a tick of that
// repository only. The tick every tickIntervalMinutes stays: it's the
// reconciliation.
//
// With webhooks (#617) this is what covers a delivery GitHub lost: a change
// a delivery already brought asks for no other tick.

export const LIST_WAITING_MS = 60_000;
export const LIST_IDLE_MS = 10 * 60_000;
const FAILED_MS = 60_000;
// How many are asked for at once.
const AT_ONCE = 5;

export interface GithubWatchDeps {
  repos: () => Promise<string[]>;
  changes: () => Promise<OpenChange[]>;
  viewing: () => Promise<Set<string>>;
  // Whether a work of the repository waits for something outside.
  waiting: (repo: string) => Promise<boolean>;
  // Which list says what changed: its issues', or only its pull requests'
  // when its issues are in another tracker.
  kind: (repo: string) => Promise<'issues' | 'pulls'>;
  list: (repo: string, last: string | null, kind: 'issues' | 'pulls') => Promise<ListProbe>;
  change: (repo: string, number: number, last: ChangeSeen, opts: { checks: boolean }) => Promise<ChangeProbe>;
  // How long each repository's checks usually take, and one more to learn from.
  typical: () => Promise<Map<string, number>>;
  learn: (repo: string, ms: number) => Promise<void>;
  tell: (event: LiveEvent) => void;
  tick: (repo: string) => Promise<void>;
  // With webhooks: when the repository's last delivery came, or null.
  delivered?: (repo: string) => Promise<Date | null>;
}

interface Watched {
  seen: ChangeSeen;
  headSha: string | null;
  quiet: number;
  nextAt: number;
  at: number;
  viewed: Viewed;
  // Over on GitHub: the model hears of it from the tick.
  over: boolean;
}

interface Listed {
  etag: string | null;
  kind: 'issues' | 'pulls';
  nextAt: number;
  at: number;
  viewed: boolean;
}

export class GithubWatch {
  private readonly changes = new Map<string, Watched>();
  private readonly lists = new Map<string, Listed>();

  constructor(private readonly deps: GithubWatchDeps) {}

  async pass(now = Date.now()): Promise<void> {
    const [repos, viewing, open, typical] = await Promise.all([this.deps.repos(), this.deps.viewing(), this.deps.changes(), this.deps.typical()]);
    const served = new Set(repos);
    const watched = open.filter((c) => served.has(c.repo));
    const keys = new Set(watched.map((c) => `${c.repo}#${c.number}`));
    for (const key of this.changes.keys()) if (!keys.has(key)) this.changes.delete(key);
    for (const repo of this.lists.keys()) if (!served.has(repo)) this.lists.delete(repo);

    const looks = [
      ...repos.map((repo) => () => this.lookAtList(repo, viewing.has(repo), now)),
      ...watched.map((change) => () => this.lookAtChange(change, viewing, typical.get(change.repo) ?? null, now)),
    ];
    for (let i = 0; i < looks.length; i += AT_ONCE) await Promise.all(looks.slice(i, i + AT_ONCE).map((look) => look()));
  }

  private async lookAtList(repo: string, viewed: boolean, now: number): Promise<void> {
    const known = this.lists.get(repo) ?? { etag: null, kind: 'issues' as const, nextAt: 0, at: 0, viewed: false };
    // Just opened: asked for now.
    const opened = viewed && !known.viewed;
    if (!opened && now < known.nextAt) return;

    const every = viewed ? VIEWED_MS : (await this.deps.waiting(repo)) ? LIST_WAITING_MS : LIST_IDLE_MS;
    try {
      const kind = await this.deps.kind(repo);
      const { changed, numbers, etag } = await this.deps.list(repo, kind === known.kind ? known.etag : null, kind);
      this.lists.set(repo, { etag, kind, nextAt: now + every, at: now, viewed });
      if (changed) await this.moved(repo, numbers, true, known.at);
    } catch (error) {
      this.lists.set(repo, { ...known, viewed, nextAt: now + retryIn(error, now) });
      log.error(`consultas periódicas: no se pudo ver si cambió algo en ${repo}`, error);
    }
  }

  private async lookAtChange({ repo, number, headSha }: OpenChange, viewing: Set<string>, typicalMs: number | null, now: number): Promise<void> {
    const key = `${repo}#${number}`;
    const known = this.changes.get(key) ?? { seen: NOTHING_SEEN, headSha, quiet: 0, nextAt: 0, at: 0, viewed: null, over: false };
    if (known.over) return;

    const viewed: Viewed = viewing.has(key) ? 'page' : viewing.has(repo) ? 'list' : null;
    const opened = viewed === 'page' && known.viewed !== 'page';
    // ronin just pushed: its checks start now.
    const pushed = headSha !== known.headSha;
    if (!opened && !pushed && now < known.nextAt) return;

    try {
      const { changed, decides, open, checks, seen } = await this.deps.change(repo, number, known.seen, { checks: opened || known.quiet % 4 === 3 });
      const quiet = changed || pushed ? 0 : known.quiet + 1;
      const waiting = { quiet, viewed, checks, checksSince: seen.runs?.startedAt ?? null, typicalMs };
      this.changes.set(key, { seen, headSha, quiet, nextAt: now + nextLook(waiting, now), at: now, viewed, over: !open });

      if (changed) await this.moved(repo, [number], decides, known.at);
      const { runs } = seen;
      if (known.seen.runs?.state === 'pending' && known.seen.sha === seen.sha && runs?.startedAt && runs.endedAt) {
        await this.deps.learn(repo, runs.endedAt - runs.startedAt);
      }
    } catch (error) {
      this.changes.set(key, { ...known, headSha, viewed, nextAt: now + retryIn(error, now) });
      log.error(`consultas periódicas: no se pudo ver si cambió ${key}`, error);
    }
  }

  // `since`: when it was last asked for, 0 if never.
  private async moved(repo: string, numbers: number[], decides: boolean, since: number): Promise<void> {
    const delivered = this.deps.delivered ? await this.deps.delivered(repo) : null;
    if (delivered && delivered.getTime() >= since) return;

    this.deps.tell({ type: 'github', repo, numbers });
    if (decides) await this.deps.tick(repo);
  }
}

// Out of calls: not before they're back. Anything else, in a minute.
export function retryIn(error: unknown, now: number): number {
  if (!(error instanceof IntegrationError) || error.code !== 'rate_limited') return FAILED_MS;

  return Math.max(FAILED_MS, error.resetAt ? error.resetAt.getTime() - now : SLOW_MS);
}
