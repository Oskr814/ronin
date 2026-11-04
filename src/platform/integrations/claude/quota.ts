import type { AccountUsage, ClaudeWindow } from '@platform/claude/claude-usage.js';
import { recordQuota, type Quota, type QuotaRecord } from '@platform/quotas/quotas.js';

// A Claude account's quota (#508), worked out here and kept in the quota
// registry, which knows no integration (S3, #501). Written with every
// measurement of the account (claude-usage.ts): the rate_limit_event of a
// run, and the run the limit stopped.

export const claudeQuotaKey = (account: string) => `claude:${account}`;

// The registry's quota of a Claude account: the window that ran out.
export type ClaudeQuota = Quota & { window?: ClaudeWindow };

// What the account's last measurement says: out until limitResetAt while
// it has a limit, else available.
export function claudeQuotaRecord(usage: AccountUsage): QuotaRecord {
  const base = { resource: claudeQuotaKey(usage.account), measuredAt: usage.measuredAt };
  if (!usage.limitHitAt || !usage.limitResetAt) return { ...base, state: 'available', source: 'rate_limit_event' };

  return {
    ...base,
    state: 'exhausted',
    resetAt: usage.limitResetAt,
    ...(usage.limitResetEstimated ? { resetEstimated: true as const } : {}),
    ...(usage.limitWindow ? { window: usage.limitWindow } : {}),
    // claude said so with its window's reset, or a run stopped on it.
    source: usage.status === 'rejected' && !usage.limitResetEstimated ? 'rate_limit_event' : 'claude-run',
  };
}

// Never throws, like recordQuota.
export async function recordClaudeQuota(usage: AccountUsage): Promise<void> {
  await recordQuota(claudeQuotaRecord(usage));
}
