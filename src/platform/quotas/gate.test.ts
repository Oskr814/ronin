import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

const setReviewStatus = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../github/github.js', () => ({ setReviewStatus }));
const info = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { info, error: vi.fn(), metric: vi.fn() } }));

const { withActiveRepo } = await import('../agents/repo-context.js');
const { recordUsageLimitHit, recordRateLimit } = await import('../claude/claude-usage.js');
const { AgentQuotaError } = await import('../agents/errors.js');
const { config } = await import('../config/config.js');
const { recordQuota } = await import('./quotas.js');
const { githubApiQuotaKey } = await import('../integrations/github/quota.js');
const { repoAgentResource } = await import('../agents/repo-agent.js');
const { githubWait, postQuotaWait, quotaWait, requireAgentQuota, resumeText } = await import('./gate.js');

// The quota gate (#508), on the files.
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-gate-'));
  vi.clearAllMocks();
});

const REPO = { productRepo: 'acme/tienda', productRepoPath: '/nope', claudeConfigDir: '/x/.claude-acme' };
const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo(REPO, fn);
const now = new Date('2026-10-16T02:00:00Z');
const outUntil = async (iso: string) => {
  await recordRateLimit('/x/.claude-acme', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse(iso) / 1000 }, now);
};

describe('the gate of an account that lost its login (#921)', () => {
  it('closes with a wait marked as the login, with how to renew it, and the status says so', async () => {
    // Arrange
    const { recordLoginLost } = await import('../agents/agent-login.js');
    await recordLoginLost('claude', 'acme', 'Saca un token nuevo con `claude setup-token`.', now);

    // Act
    const wait = await inRepo(() => quotaWait(now));

    // Assert
    expect(wait).toMatchObject({ gated: true, reason: 'login', estimated: true, hint: 'Saca un token nuevo con `claude setup-token`.' });
    expect(wait!.message).toContain('la cuenta de Claude acme no tiene sesión');
    const { quotaWaitText } = await import('./gate.js');
    expect(quotaWaitText(wait!, now)).toMatch(/^Espera que se vuelva a iniciar sesión en el agente/);
  });
});

describe('the gate of a Claude account', () => {
  it("is open while the repo's account has quota, or was never measured", async () => {
    const never = await inRepo(() => quotaWait(now));
    await recordRateLimit('/x/.claude-acme', { status: 'allowed' }, now);

    const measured = await inRepo(() => quotaWait(now));

    expect(never).toBeNull();
    expect(measured).toBeNull();
    await expect(inRepo(async () => repoAgentResource())).resolves.toBe('claude:acme');
  });

  it('closes with the gated error, until when and which window, and says so once', async () => {
    await outUntil('2026-10-16T05:00:00Z');

    const first = await inRepo(() => quotaWait(now));
    const second = await inRepo(() => quotaWait(now));

    expect(first).toBeInstanceOf(AgentQuotaError);
    expect(first).toMatchObject({ gated: true, resetAt: '2026-10-16T05:00:00.000Z', window: 'five_hour' });
    expect(second).toMatchObject({ gated: true });
    expect(info.mock.calls.filter(([line]) => String(line).includes('no tiene cuota hasta'))).toHaveLength(1);
    await expect(inRepo(() => requireAgentQuota(now))).rejects.toBeInstanceOf(AgentQuotaError);
  });

  it('opens again on its own once the reset passes', async () => {
    await recordUsageLimitHit('/x/.claude-acme', { resetAt: '2026-10-16T03:00:00.000Z' }, now);

    const later = await inRepo(() => quotaWait(new Date('2026-10-16T03:00:01Z')));

    expect(later).toBeNull();
  });
});

describe('the GitHub API', () => {
  it('waits while ronin has no calls left, saying so once', async () => {
    await recordQuota({
      resource: githubApiQuotaKey(config.githubLogin),
      state: 'exhausted',
      source: 'headers',
      measuredAt: now.toISOString(),
      resetAt: '2026-10-16T02:30:00.000Z',
    });

    const first = await githubWait(now);
    await githubWait(now);
    const after = await githubWait(new Date('2026-10-16T02:31:00Z'));

    expect(first).toMatchObject({ state: 'exhausted' });
    expect(after).toBeNull();
    expect(info.mock.calls.filter(([line]) => String(line).includes('API de GitHub'))).toHaveLength(1);
  });
});

describe('postQuotaWait', () => {
  it('puts a pending status that says until when, once per head and reset', async () => {
    const error = new AgentQuotaError('x', { resetAt: '2026-10-16T05:00:00.000Z', gated: true });

    await inRepo(() => postQuotaWait(7, error, { sha: 'abc' }, now));
    await inRepo(() => postQuotaWait(7, error, { sha: 'abc' }, now));
    await inRepo(() => postQuotaWait(7, error, { sha: 'def' }, now));

    expect(setReviewStatus).toHaveBeenCalledTimes(2);
    expect(setReviewStatus).toHaveBeenCalledWith(7, 'pending', expect.stringContaining('Espera cuota del agente: se retoma'), { sha: 'abc' });
  });
});

describe('resumeText', () => {
  it("says it in the team's day: today, tomorrow or the weekday", () => {
    const at = new Date('2026-10-16T15:00:00Z');

    expect(resumeText('2026-10-16T20:30:00Z', at)).toMatch(/^hoy a las \d\d:30$/);
    expect(resumeText('2026-10-17T16:00:00Z', at)).toMatch(/^mañana a las /);
    expect(resumeText('2026-10-20T16:00:00Z', at)).toMatch(/^el martes 20 a las /);
    expect(resumeText(undefined, at)).toBe('cuando vuelva la cuota');
  });
});
