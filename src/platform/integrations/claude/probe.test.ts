import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the accounts' usage are in the database (#831).
useTestDb(['quotas', 'claude_usage', 'claude_usage_history']);

const tokens = vi.hoisted(() => ({ byAccount: {} as Record<string, string>, gateways: {} as Record<string, { baseUrl: string; key: string }> }));
vi.mock('@platform/claude/claude-tokens.js', () => ({
  claudeAccountToken: async (account: string) => tokens.byAccount[account] ?? null,
  claudeGatewayOf: async (account: string) => tokens.gateways?.[account] ?? null,
}));

const { quotaFor, recordQuota } = await import('@platform/quotas/quotas.js');
const { accountUsage } = await import('@platform/claude/claude-usage.js');
const { spawnClaude } = await import('./process.js');
const { probeClaudeAccount, PROBE_PROMPT } = await import('./probe.js');
const { claudeQuotaKey } = await import('./quota.js');
const { callsIn, installFakeClaude, scriptRun } = await import('./simulator/fake-claude.js');
type FakeClaudeScenario = import('./simulator/fake-claude.js').FakeClaudeScenario;
type FakeClaudeCall = import('./simulator/fake-claude.js').FakeClaudeCall;
const fx = await import('./simulator/fixtures.js');

// A Claude account's quota asked again (#906), against a fake `claude`
// (simulator/fake-claude.ts): the probe runs in a directory of its own,
// where the scenario is written as it starts.

const command = installFakeClaude();
const NOW = new Date('2026-12-08T03:30:00Z');
const RESOURCE = claudeQuotaKey('northwind');

let calls: FakeClaudeCall[];

beforeEach(async () => {
  tokens.byAccount = {};
  calls = [];
  await recordQuota({ resource: RESOURCE, state: 'exhausted', source: 'claude-run', measuredAt: NOW.toISOString(), resetAt: '2099-01-01T05:00:00Z' });
});

function probe(scenario: FakeClaudeScenario) {
  return probeClaudeAccount({
    account: 'northwind',
    claudeConfigDir: '/x/.claude-northwind',
    command,
    baseEnv: { PATH: process.env.PATH, HOME: '/root', ANTHROPIC_API_KEY: 'sk-key' },
    now: () => NOW,
    spawn: async (run) => {
      scriptRun(run.cwd, scenario);
      const outcome = await spawnClaude(run);
      calls = callsIn(run.cwd);
      return outcome;
    },
  });
}

describe('probeClaudeAccount', () => {
  it('runs the smallest run there is and, when claude answers, the account has quota again', async () => {
    const answering = [
      fx.init('s'),
      fx.rateLimitEvent({ fiveHour: 0.1, sevenDay: 0.33, resetsFiveHour: '2099-01-01T05:00:00Z', resetsSevenDay: '2099-01-05T00:00:00Z' }),
      fx.result({ text: 'ok', sessionId: 's' }),
    ];

    const out = await probe({ stdout: answering });

    expect(out).toEqual({ at: NOW.toISOString(), outcome: 'available' });
    expect((await quotaFor(RESOURCE, NOW)).state).toBe('available');
    const usage = await accountUsage('northwind');
    expect(usage?.sevenDay?.utilization).toBe(0.33);
    expect(usage?.probe).toEqual(out);
    expect(calls[0].argv.slice(0, 2)).toEqual(['-p', PROBE_PROMPT]);
    expect(calls[0].argv).toEqual(expect.arrayContaining(['--model', 'haiku', '--tools', '']));
    expect(calls[0].env.CLAUDE_CONFIG_DIR).toBe('/x/.claude-northwind');
    expect(calls[0].env.ANTHROPIC_API_KEY).toBeNull();
  });

  it('still out: the quota keeps its new reset and the probe says so', async () => {
    const resetsAt = '2099-02-01T00:00:00.000Z';

    const out = await probe({ stdout: [fx.init('s'), fx.rejectedEvent(resetsAt, 'seven_day')], exitCode: 1 });

    expect(out.outcome).toBe('exhausted');
    const quota = await quotaFor(RESOURCE, NOW);
    expect(quota.state).toBe('exhausted');
    expect(quota.resetAt).toBe(resetsAt);
    expect((await accountUsage('northwind'))?.probe?.outcome).toBe('exhausted');
  });

  it("goes with the account's token, in a config of its own, when it has one", async () => {
    tokens.byAccount.northwind = 'sk-ant-oat01-inventado';

    await probe({ stdout: [fx.init('s'), fx.result({ text: 'ok', sessionId: 's' })] });

    expect(calls[0].env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-inventado');
    expect(calls[0].env.CLAUDE_CONFIG_DIR).not.toBe('/x/.claude-northwind');
  });

  it('a run that fails for another reason leaves the quota as it was and keeps why', async () => {
    const out = await probe({ stderr: ['Invalid API key · Please run /login'], exitCode: 1 });

    expect(out.outcome).toBe('failed');
    expect(out.error).toMatch(/Please run \/login/);
    expect((await quotaFor(RESOURCE, NOW)).state).toBe('exhausted');
    expect((await accountUsage('northwind'))?.probe?.outcome).toBe('failed');
  });
});
