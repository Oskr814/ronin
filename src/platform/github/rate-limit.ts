import { config } from '../config/config.js';
import { githubApiQuotaKey, recordQuota } from '../quotas/quotas.js';

// The GitHub API's rate limit (#508), as each answer tells it: what's left
// of the hour (X-RateLimit-Remaining / -Limit), when it resets
// (X-RateLimit-Reset), and how long to wait after a limit (Retry-After).
// Only for ronin's own token, the one the tick and the agents' flows spend:
// a person's token, from the dashboard, has its own limit and nothing of
// ronin waits on it.

// GitHub's words for the primary limit (REST's 403 "API rate limit
// exceeded", GraphQL's "API rate limit already exceeded" / RATE_LIMITED):
// it comes back on its own, like the secondary one.
export const PRIMARY_RATE_LIMIT_RE = /API rate limit (already )?exceeded|RATE_LIMITED/i;

// With nothing that says when (gh's own process prints no headers), try
// again in 15 minutes: the hour's limit is never further away than that by
// much, and a call that goes through clears it.
export const UNKNOWN_GITHUB_RESET_MS = 15 * 60_000;

// What's measured while there are calls left is written at most this often:
// an answer is not worth a write each.
const MEASURE_EVERY_MS = 5 * 60_000;

export interface RateLimitReading {
  exhausted: boolean;
  remaining?: number;
  limit?: number;
  resetAt?: string;
}

const numberOf = (value: string | null) => (value !== null && /^\d+$/.test(value.trim()) ? Number(value) : undefined);

// The limits that count: REST's and GraphQL's, which ronin spends on
// everything. Search's (30 a minute) runs out and back on its own, and
// nothing waits on it.
const COUNTED = ['core', 'graphql'];

// One answer's reading. Exhausted when nothing is left, or when GitHub
// refused the call with a limit (403/429 with Retry-After or nothing left).
// resetAt: Retry-After when it says, else X-RateLimit-Reset.
export function readRateLimit(headers: Headers | undefined, status: number, now = new Date()): RateLimitReading | null {
  if (!headers) return null;

  const bucket = headers.get('x-ratelimit-resource');
  if (bucket && !COUNTED.includes(bucket)) return null;

  const remaining = numberOf(headers.get('x-ratelimit-remaining'));
  const limit = numberOf(headers.get('x-ratelimit-limit'));
  const reset = numberOf(headers.get('x-ratelimit-reset'));
  const retryAfter = numberOf(headers.get('retry-after'));
  if (remaining === undefined && retryAfter === undefined) return null;

  const refused = status === 403 || status === 429;
  const exhausted = remaining === 0 || (refused && retryAfter !== undefined);
  const resetAt =
    retryAfter !== undefined && refused
      ? new Date(now.getTime() + retryAfter * 1000).toISOString()
      : reset !== undefined
        ? new Date(reset * 1000).toISOString()
        : undefined;
  return { exhausted, ...(remaining !== undefined ? { remaining } : {}), ...(limit !== undefined ? { limit } : {}), ...(resetAt ? { resetAt } : {}) };
}

// The resource of a token: ronin's own, or none (a person's, the App's).
function resourceOf(token: string | undefined): string | null {
  return token && config.githubLogin && token === config.githubToken ? githubApiQuotaKey(config.githubLogin) : null;
}

const lastMeasured = new Map<string, number>();

// Into the registry: a limit at once, a measurement now and then.
export async function noteRateLimit(token: string | undefined, reading: RateLimitReading | null, source = 'headers', now = new Date()): Promise<void> {
  const resource = resourceOf(token);
  if (!resource || !reading) return;

  const { remaining, limit } = reading;
  const measured = { ...(remaining !== undefined ? { remaining } : {}), ...(limit !== undefined ? { limit } : {}) };
  if (reading.exhausted) {
    const resetAt = reading.resetAt ?? new Date(now.getTime() + UNKNOWN_GITHUB_RESET_MS).toISOString();
    lastMeasured.delete(resource);
    await recordQuota({
      resource,
      state: 'exhausted',
      source,
      measuredAt: now.toISOString(),
      resetAt,
      ...(reading.resetAt ? {} : { resetEstimated: true as const }),
      ...measured,
    });
    return;
  }

  // A call that went through after a limit clears it on the next write.
  const last = lastMeasured.get(resource);
  if (last !== undefined && now.getTime() - last < MEASURE_EVERY_MS) return;

  lastMeasured.set(resource, now.getTime());
  await recordQuota({ resource, state: 'available', source, measuredAt: now.toISOString(), ...measured });
}

// What gh's own process says when the limit stops it, without headers.
export async function noteGhRateLimit(token: string | undefined, error: unknown, now = new Date()): Promise<void> {
  const message = error instanceof Error ? `${error.message} ${(error as { stderr?: string }).stderr ?? ''}` : String(error);
  if (PRIMARY_RATE_LIMIT_RE.test(message)) await noteRateLimit(token, { exhausted: true }, 'gh', now);
}

// For tests: forget when each resource was last measured.
export function forgetRateLimitMeasures(): void {
  lastMeasured.clear();
}
