import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state']);

const info = vi.hoisted(() => vi.fn());
const error = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { info, error, metric: vi.fn() } }));

// The repo's code integration (#970): the fake code host, with PR 7.
const { FakeCode } = await import('../integrations/fakes/code.js');
const { IntegrationError } = await import('../integrations/contract/errors.js');
const code = new FakeCode();
const project = { repo: 'acme/tienda' };
code.world.push(project, 'main', { 'a.ts': '1' });
code.nextNumber = 7;
const heads = [code.world.push(project, 'feature', { 'a.ts': '2' }, { from: 'main' })];
const pr = await code.openChange({ project, branch: 'feature', base: 'main', title: 'Algo', body: '' });
heads.push(code.world.push(project, 'feature', { 'a.ts': '3' }));
vi.mock('../integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({
    connectionId: code.connectionId,
    integration: 'github',
    site: '',
    code,
    project: { repo },
    change: (n: number) => code.changeRef({ repo }, n),
  }),
}));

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
    const wait = new AgentQuotaError('x', { resetAt: '2026-10-16T05:00:00.000Z', gated: true });
    const setStatus = vi.spyOn(code, 'setStatus');
    const [older, head] = heads;

    await inRepo(() => postQuotaWait(7, wait, { sha: older }, now));
    await inRepo(() => postQuotaWait(7, wait, { sha: older }, now));
    await inRepo(() => postQuotaWait(7, wait, { sha: head, context: 'ronin/fix-comments' }, now));

    expect(setStatus.mock.calls.map(([ref, status]) => [ref.id, status.name, status.state, status.commitSha])).toEqual([
      [pr.id, 'ronin/review', 'pending', older],
      [pr.id, 'ronin/fix-comments', 'pending', head],
    ]);
    expect(setStatus.mock.calls[0][1].description).toMatch(/^Espera cuota del agente: se retoma/);
    expect((await code.getChange(pr)).checks).toEqual([{ name: 'ronin/fix-comments', state: 'pending' }]);
  });

  it("only logs a status that doesn't go out", async () => {
    const wait = new AgentQuotaError('x', { resetAt: '2026-10-16T06:00:00.000Z', gated: true });
    code.failures.failNext('setStatus', new IntegrationError('transient', 'GitHub no responde'));

    await expect(inRepo(() => postQuotaWait(7, wait, { sha: heads[1] }, now))).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(expect.stringContaining('postQuotaWait(7, ronin/review)'), expect.anything());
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
