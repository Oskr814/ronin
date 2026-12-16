import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planFromLogin, readAccountPlan } from './claude-plans.js';

describe('planFromLogin', () => {
  it('tells Max 5× from Max 20× by the tier', () => {
    expect(planFromLogin({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' })).toEqual({ id: 'max5', name: 'Max 5×', priceUsd: 100 });
    expect(planFromLogin({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' })).toEqual({ id: 'max20', name: 'Max 20×', priceUsd: 200 });
    expect(planFromLogin({ subscriptionType: 'max', rateLimitTier: 'otro' })).toEqual({ id: 'max', name: 'Max', priceUsd: null });
  });

  it('takes Pro at its list price, and Team and Enterprise without one', () => {
    expect(planFromLogin({ subscriptionType: 'pro', rateLimitTier: 'default_claude_ai' })).toMatchObject({ id: 'pro', priceUsd: 20 });
    expect(planFromLogin({ subscriptionType: 'team' })).toMatchObject({ id: 'team', priceUsd: null });
    expect(planFromLogin({ subscriptionType: 'enterprise' })).toMatchObject({ id: 'enterprise', priceUsd: null });
  });

  it('is Desconocido when the login says nothing ronin knows', () => {
    expect(planFromLogin(null)).toMatchObject({ id: 'unknown', name: 'Desconocido', priceUsd: null });
    expect(planFromLogin({ subscriptionType: 'gratis' })).toMatchObject({ id: 'unknown' });
    expect(planFromLogin({ subscriptionType: 5 })).toMatchObject({ id: 'unknown' });
  });
});

describe('readAccountPlan', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ronin-plan-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads it from the account's login", async () => {
    await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' } }));

    const plan = await readAccountPlan(dir);

    expect(plan.id).toBe('max20');
  });

  it('is Desconocido without a login, or with one that does not read', async () => {
    const missing = await readAccountPlan(dir);
    await writeFile(join(dir, '.credentials.json'), '{ no');
    const broken = await readAccountPlan(dir);

    expect(missing.id).toBe('unknown');
    expect(broken.id).toBe('unknown');
  });
});
