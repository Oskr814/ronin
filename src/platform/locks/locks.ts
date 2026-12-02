import { priorityOf } from '../workers/priority.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { activeRepo } from '../agents/repo-context.js';
import { requireDb } from '../db/db.js';
import { aheadOf, clearWaiting, freeSlots, markWaiting, queueForSlot, release as releaseInDb, tryTake } from './locks-db.js';

// Who works on what, across every ronin process on this runner: the cron
// tick and the event handlers the webhook server starts
// (apps/api/webhooks/handler.ts) can run at the same time, so two of them must never
// take the same issue or PR at once. Each lock is a row in Postgres with a
// lease its process renews (locks-db.ts, #235 stage 3.2), so one left behind
// by a process that died is taken over instead of blocking forever. See
// docs/DESIGN.md §14.

// A resource is what a lock protects, inside the active repo: an issue
// (its whole stack of slice PRs, and its ronin/<n>/* worktrees), a PR ronin
// doesn't manage the stack of, or a repo-wide step like the auto-merge sweep.
export const issueResource = (id: number | string): string => `issue-${id}`;
export const prResource = (n: number): string => `pr-${n}`;

const POLL_MS = 2000;

// A lock: its row (scope: the repo; name: issue-12, all-0…). `id` names it
// inside this process.
interface Key {
  scope: string;
  name: string;
}
const idOf = (key: Key) => `${key.scope}\u0000${key.name}`;

// Locks this process took, so two of its own concurrent jobs never share
// one (a row alone can't tell them apart: both belong to the same process).
const held = new Set<string>();
// Held for the whole run of an event handler (pinResources): a job for one
// of these finds it already taken by its own process, and goes ahead.
const pinned = new Set<string>();

function resourceKey(resource: string): Key {
  return { scope: activeRepo().productRepo, name: resource };
}

async function take(key: Key): Promise<boolean> {
  if (held.has(idOf(key))) return false;
  held.add(idOf(key));
  if (await tryTake(requireDb(), key.scope, key.name)) return true;
  held.delete(idOf(key));
  return false;
}

async function release(key: Key): Promise<void> {
  if (!held.delete(idOf(key))) return;
  await releaseInDb(requireDb(), key.scope, key.name);
}

// Never waits: false means another process (or another job of this one) has
// it right now.
export async function tryLockResource(resource: string): Promise<boolean> {
  const key = resourceKey(resource);
  return pinned.has(idOf(key)) || take(key);
}

export async function unlockResource(resource: string): Promise<void> {
  const key = resourceKey(resource);
  if (!pinned.has(idOf(key))) await release(key);
}

export async function waitLockResource(resource: string): Promise<void> {
  while (!(await tryLockResource(resource))) await sleep(POLL_MS);
}

// Runs fn holding the resource. 'skip' gives up right away when it's taken
// (the tick: whoever has it is already on it); 'wait' waits its turn (an
// event handler: its event has to be seen once the holder is done).
export async function withResourceLock(resource: string, mode: 'skip' | 'wait', fn: () => Promise<void>): Promise<boolean> {
  if (mode === 'wait') await waitLockResource(resource);
  else if (!(await tryLockResource(resource))) return false;
  try {
    await fn();
  } finally {
    await unlockResource(resource);
  }
  return true;
}

// An event handler takes every resource its event touches before reading
// anything from GitHub, waiting for each in turn: what it reads afterwards
// is fresh, never what was there before the holder it waited on acted. In
// sorted order, so two handlers taking overlapping sets can't deadlock.
const pinnedKeys = new Map<string, Key>();
export async function pinResources(resources: string[]): Promise<void> {
  for (const resource of [...new Set(resources)].sort()) {
    await waitLockResource(resource);
    const key = resourceKey(resource);
    pinned.add(idOf(key));
    pinnedKeys.set(idOf(key), key);
  }
}

export async function unpinResources(): Promise<void> {
  for (const [id, key] of [...pinnedKeys]) {
    pinned.delete(id);
    pinnedKeys.delete(id);
    await release(key);
  }
}

// Slots shared by every process on the runner, per repo: each repo is its
// own queue (and usually its own Claude account, whose quota they protect),
// so a repo with a lot assigned never holds another back. `limit` slots
// overall in the repo (its `concurrency`, see config.ts's concurrencyFor),
// and caps[kind] of one kind — the same numbers runJobs applies inside one
// process. Rows all-<i> and kind-<kind>-<i> of the repo (locks-db.ts's
// slotsInUseDb counts them).
function slotKey(name: string): Key {
  return { scope: repoName() ?? '', name };
}

function repoName(): string | undefined {
  try {
    return activeRepo().productRepo;
  } catch {
    return undefined;
  }
}

async function takeSlot(prefix: string, count: number, onWait: () => Promise<void>, myTurn: () => Promise<boolean> = async () => true): Promise<Key> {
  for (;;) {
    if (await myTurn()) {
      for (let i = 0; i < count; i++) {
        const key = slotKey(`${prefix}-${i}`);
        if (await take(key)) return key;
      }
    }
    await onWait();
    await sleep(POLL_MS);
  }
}

// What's waiting for a slot right now, for the dashboard's queue (#65) and
// for its turn (#474): a row of lock_waits, from its first failed try until
// it has its slots.
class WaitMark {
  private row: string | null = null;
  // Its row has its turn for a slot (queue), not only the dashboard's mark.
  private queued = false;

  constructor(
    private readonly kind: string,
    private readonly label: string,
  ) {}

  // Whether one of the repo's `limit` slots is its to take (#474): with
  // nobody in line ahead of it for a free one.
  async myTurn(limit: number, priority: number): Promise<boolean> {
    const db = requireDb();
    const repo = repoName();
    try {
      return (await aheadOf(db, repo ?? null, priority, this.queued ? this.row : null)) < (await freeSlots(db, repo ?? '', limit));
    } catch {
      return true;
    }
  }

  // In line for a slot, at `priority`: the dashboard shows it waiting as set() does.
  async queue(priority: number): Promise<void> {
    if (this.queued) return;
    const repo = repoName();
    this.row = await queueForSlot(requireDb(), { kind: this.kind, label: this.label, ...(repo ? { repo } : {}) }, priority, this.row).catch(() => this.row);
    this.queued = true;
  }

  async set(): Promise<void> {
    if (this.row) return;
    const repo = repoName();
    // Only the dashboard loses it when it can't be written; the job waits all the same.
    this.row = await markWaiting(requireDb(), { kind: this.kind, label: this.label, ...(repo ? { repo } : {}) }).catch(() => null);
  }

  async clear(): Promise<void> {
    if (!this.row) return;
    const row = this.row;
    this.row = null;
    await clearWaiting(requireDb(), row).catch(() => {});
  }
}

// `priority` orders what waits for the repo's slots, the higher first, and
// in line otherwise (#474). By default the kind's, from the one table of
// priorities (workers/priority.ts, #508): what a person waits on first. The kind's own cap is first come first served.
export async function withSlots<T>(
  kind: string,
  limit: number,
  caps: Record<string, number>,
  fn: () => Promise<T>,
  label = kind,
  priority = priorityOf(kind),
): Promise<T> {
  const mark = new WaitMark(kind, label);
  const onWait = () => mark.set();
  try {
    const cap = caps[kind];
    const kindSlot = cap === undefined ? null : await takeSlot(`kind-${kind}`, cap, onWait);
    try {
      const slot = await takeSlot(
        'all',
        limit,
        () => mark.queue(priority),
        () => mark.myTurn(limit, priority),
      );
      await mark.clear();
      try {
        return await fn();
      } finally {
        await release(slot);
      }
    } finally {
      if (kindSlot) await release(kindSlot);
    }
  } finally {
    await mark.clear();
  }
}
