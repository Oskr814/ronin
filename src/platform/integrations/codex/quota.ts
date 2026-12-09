import { UNKNOWN_LIMIT_RETRY_MS } from '@platform/claude/claude-usage.js';
import { agentQuotaKey } from '@platform/agents/agent-names.js';
import { recordQuota } from '@platform/quotas/quotas.js';

// A Codex account's quota (#921), in the quota registry, under
// codex:<account>. Codex says nothing of its windows while it runs, only
// that it ran out: the run the limit stopped writes it, with the reset the
// notice gives or, without one, a time to try again.

export const codexQuotaKey = (account: string) => agentQuotaKey('codex', account);

// Never throws, like recordQuota. Returns the reset it wrote.
export async function recordCodexLimit(account: string, resetAt: string | undefined, now = new Date()): Promise<{ resetAt: string; estimated: boolean }> {
  const reset = resetAt ?? new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString();
  await recordQuota({
    resource: codexQuotaKey(account),
    state: 'exhausted',
    source: 'codex-run',
    measuredAt: now.toISOString(),
    resetAt: reset,
    ...(resetAt ? {} : { resetEstimated: true as const }),
  });

  return { resetAt: reset, estimated: !resetAt };
}
