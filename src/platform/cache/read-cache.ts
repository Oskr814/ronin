import { log } from '../logger.js';

// What the dashboard reads from GitHub, kept (#65, #368): a repo, an item's
// page, a PR's files, an exploration's findings. One cache for all of them:
//
// - A read is fresh for `ttlMs`, and stale once something it depends on
//   changed after it (`changedSince`: a run of it started or ended). A stale
//   one is still served while it's read again in the background; only the
//   first read of something is waited for.
// - After a write, it isn't dropped (#368): `expire` reads it again right
//   away, without waiting for the next request. With `wait`, the next
//   request waits for that read: the person who just wrote expects to see
//   it. Without it (a webhook, the sidebar), what's there is served
//   meanwhile.
// - What the write already knows (the comment just posted) goes straight
//   in with `update`, so nobody waits for it at all.
// - A read that fails keeps the previous one, with the error (`failed`), so
//   the page can say its GitHub data is old; it's tried again on the next
//   request after `ttlMs`.
// - Entries nobody asked for in `forgetMs` are dropped, so the cache
//   doesn't grow with every item ever opened.
//
// - One with a `store` is kept in the base too (#1293): what's asked for the
//   first time since the server started comes from there, at once, and is
//   read again in the background, since nobody knows what changed while it
//   was down. Each read, and each `update`, goes back to the base.
//
// Each entry has tags (the repo, "<repo>#<number>" of each issue or PR it
// shows) that a write or a webhook expires it by.

export interface ReadStore<T> {
  load: (key: string) => Promise<T | null>;
  save: (key: string, data: T) => Promise<void>;
  // What was served old (the base's, or a slow read's) was read again: whoever got the old one can ask for this one.
  caughtUp?: (key: string) => void;
}

export interface ReadCacheOptions<T> {
  store?: ReadStore<T>;
  // What it reads, for the log: "los archivos de acme/tienda#12".
  label: (key: string) => string;
  ttlMs: () => number;
  forgetMs?: number;
  // What changed with nobody looking (not asked for in IN_USE_MS) is read
  // again in the background for `forMs` since it was last asked for, at most
  // once every `everyMs`. Its next request doesn't wait for that turn.
  background?: { forMs: number; everyMs: number };
  // How long a request behind a write waits for its read: past it, what's
  // there is served, and `caughtUp` says when the read lands.
  behindMs?: number;
  // What's served when a read fails: the previous one with the error. If
  // it throws (`error` itself, say), so does the request.
  failed: (previous: T | undefined, message: string, error: unknown) => T;
  // Read again only for its age, with nobody saying it had changed (#1293):
  // what was kept and what came.
  reconciled?: (key: string, before: T, after: T) => void;
}

interface Entry<T> {
  data?: T;
  // Looking for it in the base, once: the first time it's asked for.
  loading?: Promise<void>;
  loaded: boolean;
  // What it serves is the base's, not read since the server started.
  old: boolean;
  // Served what it had without waiting any more for its read.
  late: boolean;
  // The last save under way: the next one waits for it.
  saving: Promise<void>;
  readAt: number;
  // When its last read landed, though it's stale since (`readAt` is 0 then).
  landedAt: number;
  // Its turn to be read in the background.
  due?: ReturnType<typeof setTimeout>;
  usedAt: number;
  // The latest read on its way; a newer one replaces it (a write after it started).
  reading?: Promise<T>;
  generation: number;
  // Written since its last read, by someone who'll ask for it next.
  behind: boolean;
  // Changed while a read was on its way (a burst of webhooks): one more
  // read once that one lands, not one per webhook.
  again: boolean;
  read: () => Promise<T>;
  failed: (previous: T | undefined, message: string, error: unknown) => T;
  tags: string[];
}

export interface GetOptions<T> {
  tags?: string[];
  // This one's own, when it isn't fresh for as long as the rest.
  ttlMs?: number;
  // This one's own, when what it serves on a failure needs more than the
  // previous read (the PR's branch).
  failed?: (previous: T | undefined, message: string, error: unknown) => T;
  changedSince?: number;
  now?: number;
  // How long the first read is waited for, and what's served if it takes
  // longer; it goes on, for the requests that follow.
  first?: { waitMs: number; meanwhile: () => T };
  // Read because someone looks at it, not for its age: what it brings isn't
  // something the periodic queries missed.
  looked?: boolean;
}

// Something asked for in this long is open on someone's screen: a webhook
// about it reads it again right away. One that isn't waits for its next request.
const IN_USE_MS = 2 * 60_000;

// What `reading` brings, or `meanwhile` if it takes longer than `ms`.
function within<T>(reading: Promise<T>, ms: number, meanwhile: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(meanwhile()), ms);
    reading.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class ReadCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly options: ReadCacheOptions<T>) {}

  get(
    key: string,
    read: () => Promise<T>,
    { tags = [], changedSince = 0, now = Date.now(), ttlMs = this.options.ttlMs(), failed = this.options.failed, first, looked = false }: GetOptions<T> = {},
  ): Promise<T> {
    this.sweep(now);
    const entry = this.entries.get(key) ?? {
      readAt: 0,
      landedAt: 0,
      usedAt: now,
      generation: 0,
      behind: false,
      again: false,
      loaded: false,
      old: false,
      late: false,
      saving: Promise.resolve(),
      read,
      failed,
      tags,
    };
    entry.read = read;
    entry.failed = failed;
    entry.tags = tags;
    entry.usedAt = now;
    this.entries.set(key, entry);
    if (this.options.store && !entry.loaded && entry.data === undefined && !entry.reading) {
      entry.loading ??= this.load(key, entry);
      return entry.loading.then(() => this.get(key, read, { tags, changedSince, now, ttlMs, failed, looked, ...(first ? { first } : {}) }));
    }
    if (entry.data !== undefined && !entry.behind && now - entry.readAt < ttlMs && entry.readAt >= changedSince) return Promise.resolve(entry.data);
    const reading = entry.reading ?? this.refresh(key, entry, !looked && entry.readAt > 0 && entry.readAt >= changedSince);
    // Never read, here or in the base: what's coming, if it comes in time.
    if (entry.data === undefined && first) return within(reading, first.waitMs, first.meanwhile);

    const { behindMs } = this.options;
    if (entry.behind && entry.data !== undefined && behindMs !== undefined) {
      return within(reading, behindMs, () => {
        entry.late = true;
        return entry.data!;
      });
    }

    // Behind a write, or never read: what's coming. Otherwise what's there, meanwhile.
    return entry.behind || entry.data === undefined ? reading : Promise.resolve(entry.data);
  }

  // Someone looks at it: read again if its last read is older than
  // `maxAgeMs`, and waits for that read, or for the one on its way. Whether
  // there was one, so whoever has the previous one asks for it again.
  async fresh(key: string, read: () => Promise<T>, { maxAgeMs, ...options }: Omit<GetOptions<T>, 'ttlMs' | 'first'> & { maxAgeMs: number }): Promise<boolean> {
    await this.get(key, read, { ...options, ttlMs: maxAgeMs, looked: true });
    const reading = this.entries.get(key)?.reading;
    if (!reading) return false;
    await reading;

    return true;
  }

  // After a write to, or a webhook about, what's tagged `tag`: read again
  // now. `wait`: the next request waits for that read.
  expire(tag: string, { wait = false, now = Date.now() }: { wait?: boolean; now?: number } = {}): void {
    for (const [key, entry] of this.entries) {
      if (!entry.tags.includes(tag)) continue;
      entry.readAt = 0;
      const idle = now - entry.usedAt >= IN_USE_MS;
      if (idle && this.options.background) {
        this.readLater(key, entry, this.options.background, now);
      } else if (wait) {
        // Not the read under way, which may have started before the write.
        entry.behind = true;
        void this.refresh(key, entry);
      } else if (entry.reading) {
        entry.again = true;
      } else if (!idle) {
        void this.refresh(key, entry);
      }
    }
  }

  // Changes what's kept of everything tagged `tag`, as a write left it.
  update(tag: string, change: (data: T) => T): void {
    for (const [key, entry] of this.entries) {
      if (!entry.tags.includes(tag) || entry.data === undefined) continue;
      entry.data = change(entry.data);
      this.save(key, entry);
    }
  }

  // The same before the write is done (#1293). Returns how to take it back,
  // where nothing newer was read meanwhile.
  patch(tag: string, change: (data: T) => T): () => void {
    const undo: Array<() => void> = [];
    for (const [key, entry] of this.entries) {
      const before = entry.data;
      if (!entry.tags.includes(tag) || before === undefined) continue;

      const after = change(before);
      if (after === before) continue;
      entry.data = after;
      this.save(key, entry);
      undo.push(() => {
        if (entry.data !== after) return;
        entry.data = before;
        this.save(key, entry);
      });
    }

    return () => undo.forEach((back) => back());
  }

  // Nobody knows what changed meanwhile (the events were cut): each one is
  // read again on its next request.
  distrust(): void {
    for (const entry of this.entries.values()) entry.readAt = 0;
  }

  // Drops everything tagged `tag`: its next request reads it from scratch,
  // and waits for it (what it's read with changed, like a repo's settings).
  forget(tag: string): void {
    for (const [key, entry] of this.entries) if (entry.tags.includes(tag)) this.entries.delete(key);
  }

  // Whether anything is kept under `key`, read or on its way.
  has(key: string): boolean {
    return this.entries.has(key);
  }

  clear(): void {
    this.entries.clear();
  }

  // From the base, as old: served, and read again behind it.
  private async load(key: string, entry: Entry<T>): Promise<void> {
    try {
      const data = await this.options.store!.load(key);
      if (data === null || entry.data !== undefined) return;
      entry.data = data;
      entry.old = true;
    } catch (error) {
      log.error(`tablero: no se pudo leer ${this.options.label(key)} de la base`, error);
    } finally {
      entry.loaded = true;
    }
  }

  // What the entry has now, after the saves before it.
  private save(key: string, entry: Entry<T>): void {
    const store = this.options.store;
    const data = entry.data;
    if (!store || data === undefined) return;

    entry.saving = entry.saving
      .then(() => store.save(key, data))
      .catch((error: unknown) => log.error(`tablero: no se pudo guardar ${this.options.label(key)} en la base`, error));
  }

  // Once per turn, however many changes there were meanwhile.
  private readLater(key: string, entry: Entry<T>, { forMs, everyMs }: { forMs: number; everyMs: number }, now: number): void {
    if (entry.due || now - entry.usedAt >= forMs) return;

    entry.due = setTimeout(
      () => {
        entry.due = undefined;
        // Read meanwhile, or dropped.
        if (entry.readAt === 0 && !entry.reading && this.entries.get(key) === entry) void this.refresh(key, entry);
      },
      Math.max(0, entry.landedAt + everyMs - now),
    );
    entry.due.unref?.();
  }

  // `aged`: only for its age, nothing said it changed.
  private refresh(key: string, entry: Entry<T>, aged = false): Promise<T> {
    clearTimeout(entry.due);
    entry.due = undefined;
    const generation = ++entry.generation;
    const before = entry.data;
    const current = () => entry.generation === generation;
    const reading = entry
      .read()
      .then((data) => {
        if (current()) {
          if (aged && !entry.old && !entry.again && before !== undefined && entry.data === before) this.options.reconciled?.(key, before, data);
          entry.data = data;
          entry.readAt = Date.now();
          entry.landedAt = entry.readAt;
          entry.behind = false;
          this.save(key, entry);
          if (entry.old || entry.late) this.options.store?.caughtUp?.(key);
          entry.old = false;
          entry.late = false;
        }
        return data;
      })
      .catch((error: unknown) => {
        log.error(`tablero: no se pudo leer ${this.options.label(key)} de GitHub`, error);
        const data = entry.failed(entry.data, (error as Error).message.split('\n')[0] ?? '', error);
        if (current()) {
          entry.data = data;
          // Tried again on the next request after the TTL, not on every one of them.
          entry.readAt = Date.now();
          entry.landedAt = entry.readAt;
          entry.behind = false;
        }
        return data;
      })
      .finally(() => {
        if (entry.reading !== reading) return;
        entry.reading = undefined;
        if (entry.again) {
          entry.again = false;
          entry.readAt = 0;
          void this.refresh(key, entry);
        }
      });
    entry.reading = reading;
    // A read in the background that nobody waits for may still fail (a
    // `failed` that throws): handled here, never an unhandled rejection.
    reading.catch(() => {});
    return reading;
  }

  private sweep(now: number): void {
    const forgetMs = this.options.forgetMs;
    if (forgetMs === undefined) return;
    for (const [key, entry] of this.entries) if (!entry.reading && now - entry.usedAt > forgetMs) this.entries.delete(key);
  }
}
