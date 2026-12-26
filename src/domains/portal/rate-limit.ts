// Attempts per key in a sliding window (#114): logins per email and per IP,
// reset-link requests. In memory: a restart forgets them, which only gives
// an attacker a fresh window every deploy — the per-email limit still makes
// guessing a password hopeless.
//
// Whoever asks chooses the keys (an email made up each time), so there's a
// limit to how many it keeps and how long each one is: past it, the one
// without attempts for the longest goes.

const MAX_KEYS = 10_000;
const MAX_KEY_LENGTH = 320;

export class RateLimit {
  // By their last attempt, the oldest first.
  private hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = MAX_KEYS,
  ) {}

  get size(): number {
    return this.hits.size;
  }

  private recent(key: string, now: number): number[] {
    const kept = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (kept.length) this.hits.set(key, kept);
    else this.hits.delete(key);
    return kept;
  }

  blocked(key: string, now = Date.now()): boolean {
    return this.recent(key.slice(0, MAX_KEY_LENGTH), now).length >= this.max;
  }

  hit(key: string, now = Date.now()): void {
    const short = key.slice(0, MAX_KEY_LENGTH);
    const kept = this.recent(short, now);
    this.hits.delete(short);
    if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
    this.hits.set(short, [...kept, now]);
  }

  // Takes back the last attempt: it was counted before knowing how it went.
  undo(key: string): void {
    const short = key.slice(0, MAX_KEY_LENGTH);
    const kept = this.hits.get(short)?.slice(0, -1);
    if (kept?.length) this.hits.set(short, kept);
    else this.hits.delete(short);
  }

  clear(key: string): void {
    this.hits.delete(key.slice(0, MAX_KEY_LENGTH));
  }

  reset(): void {
    this.hits.clear();
  }
}

// An attempt counted in each limit before it's checked, or in none when one
// of them is full: many at once don't get in before the first one fails.
export type Attempt = Array<[limit: RateLimit, key: string]>;

export function takeAttempt(attempt: Attempt): boolean {
  if (attempt.some(([limit, key]) => limit.blocked(key))) return false;
  for (const [limit, key] of attempt) limit.hit(key);

  return true;
}

export function undoAttempt(attempt: Attempt): void {
  for (const [limit, key] of attempt) limit.undo(key);
}
