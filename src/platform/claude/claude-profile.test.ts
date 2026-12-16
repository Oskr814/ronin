import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../db/use-test-db.js';

useTestDb(['claude_account_profiles']);

const tokens = vi.hoisted(() => ({ byAccount: new Map<string, string>() }));
vi.mock('./claude-tokens.js', () => ({ claudeAccountToken: async (account: string) => tokens.byAccount.get(account) ?? null }));
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { fetchProfilePlan, planFromProfile, profilePlans, readProfilePlan } = await import('./claude-profile.js');

const profile = (organization_type: string, rate_limit_tier?: string) => ({ account: { uuid: 'x' }, organization: { organization_type, rate_limit_tier } });
const answering = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('planFromProfile', () => {
  it("reads the organization's type and tier as Claude Code does", () => {
    expect(planFromProfile(profile('claude_max', 'default_claude_max_20x')).id).toBe('max20');
    expect(planFromProfile(profile('claude_max', 'default_claude_max_5x')).id).toBe('max5');
    expect(planFromProfile(profile('claude_pro', 'default_claude_ai')).id).toBe('pro');
    expect(planFromProfile(profile('claude_team')).id).toBe('team');
    expect(planFromProfile(profile('claude_enterprise')).id).toBe('enterprise');
  });

  it('is Desconocido for what it does not know', () => {
    expect(planFromProfile(profile('api')).id).toBe('unknown');
    expect(planFromProfile(null).id).toBe('unknown');
    expect(planFromProfile({ organization: 'max' }).id).toBe('unknown');
  });
});

describe('fetchProfilePlan', () => {
  it("asks the profile with the account's token", async () => {
    const fetchImpl = answering(200, profile('claude_max', 'default_claude_max_20x'));

    const plan = await fetchProfilePlan('sk-ant-oat01-inventado', fetchImpl);

    expect(plan.id).toBe('max20');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.anthropic.com/api/oauth/profile',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer sk-ant-oat01-inventado' }) }),
    );
  });

  it('throws when it does not answer', async () => {
    await expect(fetchProfilePlan('t', answering(401, {}))).rejects.toThrow(/401/);
  });
});

describe('readProfilePlan', () => {
  beforeEach(() => {
    tokens.byAccount = new Map([['northwind', 'sk-ant-oat01-inventado']]);
  });

  it('keeps what Anthropic said, and the next read replaces it', async () => {
    await readProfilePlan('northwind', answering(200, profile('claude_pro')));
    const first = (await profilePlans()).get('northwind');
    await readProfilePlan('northwind', answering(200, profile('claude_max', 'default_claude_max_5x')));
    const second = (await profilePlans()).get('northwind');

    expect(first?.id).toBe('pro');
    expect(second?.id).toBe('max5');
  });

  it('keeps what was read before when it fails, says nothing known, or the account has no token', async () => {
    await readProfilePlan('northwind', answering(200, profile('claude_pro')));

    await readProfilePlan('northwind', answering(500, {}));
    await readProfilePlan('northwind', answering(200, profile('api')));
    const fetchImpl = answering(200, profile('claude_max', 'default_claude_max_20x'));
    await readProfilePlan('contoso', fetchImpl);

    expect((await profilePlans()).get('northwind')?.id).toBe('pro');
    expect((await profilePlans()).has('contoso')).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
