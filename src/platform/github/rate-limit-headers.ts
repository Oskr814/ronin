// The GitHub API's rate limit as an answer's headers tell it (#508), with
// nothing else: no config, no quota registry. rate-limit.ts writes it into
// the registry for ronin's own token; the integrations' client
// (integrations/github/client.ts) reads it for any token it's given.

// GitHub's words for the primary limit (REST's 403 "API rate limit
// exceeded", GraphQL's "API rate limit already exceeded" / RATE_LIMITED):
// it comes back on its own, like the secondary one.
export const PRIMARY_RATE_LIMIT_RE = /API rate limit (already )?exceeded|RATE_LIMITED/i;

// With nothing that says when (gh's own process prints no headers), try
// again in 15 minutes: the hour's limit is never further away than that by
// much, and a call that goes through clears it.
export const UNKNOWN_GITHUB_RESET_MS = 15 * 60_000;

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
