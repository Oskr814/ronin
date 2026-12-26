import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { LiveEvent } from '@platform/events/bus.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { staleProjects } from '@domains/model/projects/store.js';
import { workItemId } from '@domains/model/keys.js';
import { reposOfIssues, trackerSources, worksAwaitingAnswer, type TrackerSource, type WaitingWork } from '@domains/model/watched.js';
import { SLOW_MS, SOON_MS, VIEWED_MS, WORKING_EVERY_MS, backoff } from './cadence.js';
import { retryIn } from './github.js';
import { openWorkOf, type OpenWork } from './store.js';

// What changes in Linear and JIRA outside ronin (#1293). They have no ETag:
// one query per workspace brings what was updated since the last one
// (changedSince), every 30 s with the dashboard open and every 5 minutes
// without. What moved is told to the dashboard (`tracker`, with its issues),
// and a tick of the repositories whose works it touches takes it from there.
//
// A comment doesn't always move the issue's date, so the last comment is
// also asked for: of a work that waits for an answer, soon after ronin asks
// and each time later; of a work whose page is open, every 15 s while it is, and
// every 30 minutes for some hours after (store.ts, workingNow).

const SCOPE = 'watch';
// Without a cursor yet, the tick's first read of the tracker brings one.
const NO_CURSOR_MS = 60_000;
const ANSWER_MAX_MS = 15 * 60_000;
// What was seen of a page closed a while ago: when it opens again, a comment
// made meanwhile is seen. Past this, its read is old anyway (reconcile.ts).
const OPEN_KEPT_MS = 30 * 60_000;

export interface TrackerWatchDeps {
  db: Db;
  resolve: (connectionId: string) => Promise<IssuesIntegration>;
  viewing: () => Promise<Set<string>>;
  // The works someone was working with, not open any more.
  working?: () => Promise<Set<string>>;
  tell: (event: LiveEvent) => void;
  tick: (repo: string) => Promise<void>;
}

interface Asked {
  nextAt: number;
  viewed: boolean;
}

interface Answer extends Asked {
  // The last comment seen, undefined before the first look.
  last?: string | null;
  quiet: number;
}

interface Opened {
  last: string | null;
  nextAt: number;
  seenAt: number;
  // Its page is open, not only worked with a while ago.
  viewed: boolean;
}

// The works of the source among what's open, by its keys.
const worksIn = ({ connectionId, repos }: TrackerSource, keys: Set<string>): OpenWork[] =>
  [...keys].map(openWorkOf).filter((w): w is OpenWork => w !== null && w.connectionId === connectionId && repos.includes(w.repo));

export class TrackerWatch {
  private readonly sources = new Map<string, Asked>();
  private readonly answers = new Map<string, Answer>();
  private readonly opened = new Map<string, Opened>();

  constructor(private readonly deps: TrackerWatchDeps) {}

  async pass(now = Date.now()): Promise<void> {
    const [sources, viewing, worked] = await Promise.all([trackerSources(this.deps.db), this.deps.viewing(), this.deps.working?.() ?? new Set<string>()]);
    for (const source of sources) {
      const key = `${source.connectionId} ${source.workspace}`;
      const known = this.sources.get(key) ?? { nextAt: 0, viewed: false };
      const viewed = source.repos.some((repo) => viewing.has(repo));
      const [open, working] = [worksIn(source, viewing), worksIn(source, worked)];
      try {
        await this.lookForAnswers(source, viewed, now);
        await this.lookAtOpenWorks(source, open, working, now);
        if (now < known.nextAt && !(viewed && !known.viewed)) continue;

        const wait = await this.lookAt(source);
        this.sources.set(key, { viewed, nextAt: now + (wait ?? (viewed ? VIEWED_MS : SLOW_MS)) });
      } catch (error) {
        this.sources.set(key, { viewed, nextAt: now + retryIn(error, now) });
        log.error(`consultas periódicas: no se pudo ver qué cambió en el tracker de ${source.workspace}`, error);
      }
    }
  }

  // Returns when to come back, if it isn't the usual.
  private async lookAt({ connectionId, workspace, repos }: TrackerSource): Promise<number | null> {
    const cursor = await this.cursorOf(connectionId);
    if (cursor === null) return NO_CURSOR_MS;

    const issues = await this.deps.resolve(connectionId);
    const { items, next, hasMore } = await issues.changedSince(cursor);
    if (items.length) {
      const changed = items.map((work) => workItemId(work.key, workspace));
      const working = await reposOfIssues(
        this.deps.db,
        connectionId,
        items.map((work) => work.ref.id),
      );
      await staleProjects(this.deps.db, { connectionId });
      for (const repo of repos) this.deps.tell({ type: 'tracker', repo, items: changed });
      for (const repo of working) await this.deps.tick(repo);
    }
    if (next !== cursor) await this.keepCursor(connectionId, next);

    return hasMore ? 0 : null;
  }

  // Its own, or where the tick's last read got to.
  private async cursorOf(connectionId: string): Promise<string | null> {
    const rows = await this.deps.db
      .selectFrom('sync_cursors')
      .select(['scope', 'cursor'])
      .where('connection_id', '=', connectionId)
      .where((eb) => eb.or([eb('scope', '=', SCOPE), eb('scope', 'like', 'ingest:%')]))
      .orderBy('updated_at', 'desc')
      .execute();

    return (rows.find((r) => r.scope === SCOPE) ?? rows[0])?.cursor ?? null;
  }

  private async keepCursor(connectionId: string, cursor: string): Promise<void> {
    await this.deps.db
      .insertInto('sync_cursors')
      .values({ connection_id: connectionId, scope: SCOPE, cursor })
      .onConflict((oc) => oc.columns(['connection_id', 'scope']).doUpdateSet({ cursor, updated_at: new Date().toISOString() }))
      .execute();
  }

  private async lookForAnswers({ connectionId, workspace, repos }: TrackerSource, viewed: boolean, now: number): Promise<void> {
    const works = (await worksAwaitingAnswer(this.deps.db, connectionId)).filter((work) => repos.includes(work.repo));
    const waiting = new Set(works.map((work) => `${connectionId} ${work.workId}`));
    for (const key of this.answers.keys()) if (key.startsWith(`${connectionId} `) && !waiting.has(key)) this.answers.delete(key);
    for (const work of works) await this.lookForAnswer(work, workspace, viewed, now);
  }

  private async lookForAnswer(work: WaitingWork, workspace: string, viewed: boolean, now: number): Promise<void> {
    const key = `${work.ref.connectionId} ${work.workId}`;
    const known = this.answers.get(key) ?? { nextAt: 0, viewed: false, quiet: 0 };
    if (now < known.nextAt) return;

    const issues = await this.deps.resolve(work.ref.connectionId);
    const last = (await issues.comments(work.ref, { last: 1 }))[0]?.ref.id ?? null;
    const moved = known.last !== undefined && last !== known.last;
    const quiet = moved ? 0 : known.quiet + 1;
    this.answers.set(key, { last, quiet, viewed, nextAt: now + backoff(quiet, viewed ? SLOW_MS : ANSWER_MAX_MS) });
    if (!moved) return;

    this.deps.tell({ type: 'tracker', repo: work.repo, items: work.key ? [workItemId(work.key, workspace)] : [] });
    await this.deps.tick(work.repo);
  }

  private async lookAtOpenWorks({ connectionId }: TrackerSource, open: OpenWork[], working: OpenWork[], now: number): Promise<void> {
    for (const [key, seen] of this.opened) if (key.startsWith(`${connectionId} `) && now - seen.seenAt > OPEN_KEPT_MS) this.opened.delete(key);
    for (const work of open) await this.lookAtOpenWork(work, true, now);
    for (const work of working) await this.lookAtOpenWork(work, false, now);
  }

  private async lookAtOpenWork(work: OpenWork, viewed: boolean, now: number): Promise<void> {
    const key = `${work.connectionId} ${work.externalId}`;
    const known = this.opened.get(key);
    const opened = viewed && !known?.viewed;
    if (known && !opened && now < known.nextAt) {
      known.seenAt = now;
      return;
    }

    const issues = await this.deps.resolve(work.connectionId);
    const last = (await issues.comments({ connectionId: work.connectionId, kind: 'work', id: work.externalId }, { last: 1 }))[0]?.ref.id ?? null;
    this.opened.set(key, { last, nextAt: now + (viewed ? SOON_MS : WORKING_EVERY_MS), seenAt: now, viewed });
    if (!known || last === known.last) return;

    this.deps.tell({ type: 'tracker', repo: work.repo, items: [work.item] });
  }
}
