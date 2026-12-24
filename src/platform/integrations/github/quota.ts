import type { RateLimitReading } from './rate-limit-headers.js';
import type { QuotaView } from '@platform/integrations/contract/common.js';
import type { Quota } from '@platform/quotas/quotas.js';

// GitHub's quota (#508), worked out here and kept in the quota registry,
// which knows no integration (S3, #501):
//
//   github-api:<login>   the API's calls, for ronin's own token: what each
//                        answer's X-RateLimit-* and Retry-After say
//                        (integrations/github/rate-limit.ts).
//
// A code connection's quota() (code.ts) is its token's API calls, whoever's
// it is: apiQuotaView over its client's last answers.

export const githubApiQuotaKey = (login: string) => `github-api:${login.toLowerCase()}`;

// The registry's quota of the API: what's left of the hour's calls, from its last answer.
export type GithubApiQuota = Quota & { remaining?: number; limit?: number };

// What a token has left of the API's hour, from the last reading of each
// limit (REST's, GraphQL's): out while one of them is and its reset hasn't
// come; else the fuller one's use.
export function apiQuotaView(readings: RateLimitReading[], now = new Date()): QuotaView {
  const live = readings.filter((r) => !(r.exhausted && r.resetAt && Date.parse(r.resetAt) <= now.getTime()));
  const out = live.filter((r) => r.exhausted);
  if (out.length > 0) {
    const resets = out.flatMap((r) => (r.resetAt ? [Date.parse(r.resetAt)] : []));

    return { exhausted: true, used: 1, resetAt: resets.length === out.length ? new Date(Math.max(...resets)) : null };
  }

  const used = live.flatMap((r) => (r.limit && r.remaining !== undefined ? [1 - r.remaining / r.limit] : []));

  return { exhausted: false, used: used.length > 0 ? Math.max(...used) : null, resetAt: null };
}
