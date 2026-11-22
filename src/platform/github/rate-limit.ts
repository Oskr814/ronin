import { config } from '../config/config.js';
import { recordQuota } from '../quotas/quotas.js';
import { githubApiQuotaKey } from '../integrations/github/quota.js';
import { PRIMARY_RATE_LIMIT_RE, UNKNOWN_GITHUB_RESET_MS, type RateLimitReading } from './rate-limit-headers.js';

export { PRIMARY_RATE_LIMIT_RE, UNKNOWN_GITHUB_RESET_MS, readRateLimit, type RateLimitReading } from './rate-limit-headers.js';

// The GitHub API's rate limit (#508), as each answer tells it: what's left
// of the hour (X-RateLimit-Remaining / -Limit), when it resets
// (X-RateLimit-Reset), and how long to wait after a limit (Retry-After).
// Only for ronin's own token, the one the tick and the agents' flows spend:
// a person's token, from the dashboard, has its own limit and nothing of
// ronin waits on it.

// What's measured while there are calls left is written at most this often:
// an answer is not worth a write each.
const MEASURE_EVERY_MS = 5 * 60_000;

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
