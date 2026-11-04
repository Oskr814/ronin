import { recordQuota } from '@platform/quotas/quotas.js';
import type { Quota } from '@platform/quotas/quotas.js';

// GitHub's quotas (#508), worked out here and kept in the quota registry,
// which knows no integration (S3, #501):
//
//   github-api:<login>   the API's calls, for ronin's own token: what each
//                        answer's X-RateLimit-* and Retry-After say
//                        (platform/github/rate-limit.ts).
//   actions:<owner/name> a repo's Actions minutes: a job GitHub didn't
//                        start for billing. Out until the 1st of next month.

export const githubApiQuotaKey = (login: string) => `github-api:${login.toLowerCase()}`;
export const actionsQuotaKey = (repo: string) => `actions:${repo.toLowerCase()}`;

// The registry's quota of the API: what's left of the hour's calls, from its last answer.
export type GithubApiQuota = Quota & { remaining?: number; limit?: number };

// The registry's quota of a repo's Actions: the label of ronin's runner while it takes the repo's CI.
export type ActionsQuota = Quota & { hostedBy?: string };

// The 1st of next month, 00:00 UTC: when GitHub gives Actions its minutes back.
export function nextMonthStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

// A repo whose Actions minutes ran out: until the month ends.
export async function recordActionsExhausted(repo: string, opts: { hostedBy?: string } = {}, now = new Date()): Promise<void> {
  await recordQuota({
    resource: actionsQuotaKey(repo),
    state: 'exhausted',
    source: 'ci',
    measuredAt: now.toISOString(),
    resetAt: nextMonthStart(now),
    ...(opts.hostedBy ? { hostedBy: opts.hostedBy } : {}),
  });
}
