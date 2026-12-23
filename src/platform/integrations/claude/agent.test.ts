import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state', 'claude_usage', 'claude_usage_history']);

const tokens = vi.hoisted(() => ({ byAccount: {} as Record<string, string>, gateways: {} as Record<string, { baseUrl: string; key: string }> }));
vi.mock('@platform/claude/claude-tokens.js', () => ({
  claudeAccountToken: async (account: string) => tokens.byAccount[account] ?? null,
  claudeGatewayOf: async (account: string) => tokens.gateways?.[account] ?? null,
}));
const runDirs = vi.hoisted(() => ({ made: [] as string[], removed: [] as string[] }));
vi.mock('@platform/claude/run-config.js', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    keptConfigDir: async (dir: string) => {
      fs.mkdirSync(dir, { recursive: true });
    },
    makeRunConfigDir: async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ronin-run-config-'));
      runDirs.made.push(dir);
      return dir;
    },
    removeRunConfigDir: async (dir: string) => {
      runDirs.removed.push(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
});

const { describeAgentContract } = await import('@platform/integrations/contract-tests/agent.js');
const { expectIntegrationError } = await import('@platform/integrations/contract-tests/common.js');
const { quotaFor, recordQuota } = await import('@platform/quotas/quotas.js');
const { recordRateLimit } = await import('@platform/claude/claude-usage.js');
const { ClaudeAgent } = await import('./agent.js');
const { claudeQuotaKey } = await import('./quota.js');
const { callsIn, installFakeClaude, scriptRun } = await import('./simulator/fake-claude.js');
const fx = await import('./simulator/fixtures.js');

// The Claude agent against a fake `claude` (simulator/fake-claude.ts), on
// the registry's files (no DATABASE_URL).

const command = installFakeClaude();
let worktree: string;

beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-claude-agent-logs-'));
  worktree = mkdtempSync(join(tmpdir(), 'ronin-claude-agent-wt-'));
  tokens.byAccount = {};
  runDirs.made = [];
  runDirs.removed = [];
});

afterEach(() => {
  vi.useRealTimers();
});

function agentFor(opts: Partial<ConstructorParameters<typeof ClaudeAgent>[0]> = {}) {
  return new ClaudeAgent({
    connectionId: 'conn-claude',
    account: 'northwind',
    claudeConfigDir: '/x/.claude-northwind',
    command,
    baseEnv: { PATH: process.env.PATH, HOME: '/root', NODE_ENV: 'production', ANTHROPIC_API_KEY: 'sk-key', RONIN_SECRET: 'not-for-agents' },
    ...opts,
  });
}

function succeeding(sessionId = 'session-1'): string[] {
  return [
    fx.init(sessionId),
    fx.rateLimitEvent({ fiveHour: 0.4, sevenDay: 0.2, resetsFiveHour: '2099-01-01T05:00:00Z', resetsSevenDay: '2099-01-05T00:00:00Z' }),
    fx.says('Reviewing the change.'),
    fx.toolUse('Bash', { command: 'pnpm test' }),
    fx.result({ text: '{"ok":true}', sessionId }),
  ];
}

describeAgentContract('claude', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'ronin-claude-contract-'));
  scriptRun(wt, { stdout: succeeding() });

  return {
    integration: agentFor({ capabilities: { actions: false } }),
    workspace: { path: wt },
    task: () => ({ runId: 'run-1', prompt: 'do it' }),
    world: {
      exhaustQuota: async () => {
        const resetAt = new Date(Date.now() + 5 * 3600_000);
        await recordQuota({
          resource: claudeQuotaKey('northwind'),
          state: 'exhausted',
          source: 'claude-run',
          measuredAt: new Date().toISOString(),
          resetAt: resetAt.toISOString(),
        });
        return resetAt;
      },
    },
  };
});

describe('a run that goes well', () => {
  it('answers with the result and its session, and streams its steps and totals', async () => {
    scriptRun(worktree, { stdout: succeeding('session-7') });
    const steps: unknown[] = [];
    const stats: unknown[] = [];

    const result = await agentFor().run({ runId: 'run-1', prompt: 'do it', onStep: (s) => steps.push(s), onStats: (s) => stats.push(s) }, { path: worktree });

    expect(result).toMatchObject({ status: 'succeeded', output: '{"ok":true}', transcriptRef: 'session-7' });
    expect(result).not.toHaveProperty('error');
    expect(steps).toEqual([
      { kind: 'text', text: 'Reviewing the change.' },
      { kind: 'tool', name: 'Bash', summary: '$ pnpm test' },
    ]);
    expect(stats).toContainEqual({ sessionId: 'session-7' });
    expect(stats).toContainEqual(expect.objectContaining({ inputTokens: 1200, numTurns: 3 }));
  });

  it("keeps the account's usage, and quota() says how full its fullest window is", async () => {
    scriptRun(worktree, { stdout: succeeding() });
    const agent = agentFor();

    await agent.run({ runId: 'run-1', prompt: 'do it' }, { path: worktree });

    expect(await agent.quota()).toEqual({ exhausted: false, used: 0.4, resetAt: null });
  });

  it('turns the task into the arguments of claude -p', async () => {
    scriptRun(worktree, { stdout: succeeding() });
    const task = { runId: 'run-1', prompt: 'do it', model: 'haiku', effort: 'low', pluginDir: '/plugin', subagentsFile: '/a.json', mcpConfigFile: '/m.json' };

    await agentFor().run(task, { path: worktree });

    const [call] = callsIn(worktree);
    expect(call.argv.slice(0, 2)).toEqual(['-p', 'do it']);
    expect(call.argv.join(' ')).toContain('--model haiku --effort low --agents /a.json --mcp-config /m.json --strict-mcp-config');
    expect(call.argv.join(' ')).toContain('--plugin-dir /plugin --setting-sources user');
    expect(call.argv).toContain('--disallowedTools');
  });

  it('runs a plain call to the model without any tool', async () => {
    scriptRun(worktree, { stdout: succeeding() });

    await agentFor().run({ runId: 'run-1', prompt: 'a subject', tools: 'none' }, { path: worktree });

    const [call] = callsIn(worktree);
    expect(call.argv.join(' ')).toContain('--tools ');
    expect(call.argv).not.toContain('--disallowedTools');
  });
});

describe('the environment of a run', () => {
  it("is sealed: the workspace's variables and the account's config, none of ronin's secrets nor its API key", async () => {
    scriptRun(worktree, { stdout: succeeding() });

    await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree, env: { GH_TOKEN: 'read-token' } });

    const [call] = callsIn(worktree);
    expect(call.env).toMatchObject({ GH_TOKEN: 'read-token', CLAUDE_CONFIG_DIR: '/x/.claude-northwind', HOME: '/root' });
    expect(call.env).toMatchObject({ RONIN_SECRET: null, NODE_ENV: null, ANTHROPIC_API_KEY: null, CLAUDE_CODE_OAUTH_TOKEN: null });
  });

  it("keeps ronin's environment when the agent isn't sealed, still without the API key", async () => {
    scriptRun(worktree, { stdout: succeeding() });

    await agentFor({ capabilities: { sealed: false } }).run({ runId: 'run-1', prompt: 'do it' }, { path: worktree });

    expect(callsIn(worktree)[0].env).toMatchObject({ RONIN_SECRET: 'not-for-agents', ANTHROPIC_API_KEY: null, NODE_ENV: null });
  });

  it("as an agent's user, goes on the account's token in a config of its own, deleted afterwards", async () => {
    tokens.byAccount.northwind = 'sk-ant-oat-test';
    scriptRun(worktree, { stdout: succeeding() });
    const me = { name: 'agent-1', uid: process.getuid!(), gid: process.getgid!(), home: worktree };

    await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree, runAs: me });

    const [call] = callsIn(worktree);
    expect(call.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-test', CLAUDE_CONFIG_DIR: runDirs.made[0] });
    expect(call.uid).toBe(me.uid);
    expect(runDirs.removed).toEqual(runDirs.made);
    expect(existsSync(runDirs.made[0])).toBe(false);
  });

  it("a conversation's run resumes the agent's session in the config it keeps for the next (#841)", async () => {
    tokens.byAccount.northwind = 'sk-ant-oat-test';
    scriptRun(worktree, { stdout: succeeding() });
    const me = { name: 'agent-1', uid: process.getuid!(), gid: process.getgid!(), home: worktree };
    const kept = join(worktree, 'P-3.agent', 'claude');

    await agentFor().run({ runId: 'run-1', prompt: 'lo nuevo', session: { resume: 's-1', dir: kept } }, { path: worktree, runAs: me });

    const [call] = callsIn(worktree);
    expect(call.argv.join(' ')).toContain('--resume s-1');
    expect(call.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-test', CLAUDE_CONFIG_DIR: kept });
    expect(runDirs.made).toEqual([]);
    expect(existsSync(kept)).toBe(true);
  });

  it("doesn't run as an agent's user without the account's token: unauthorized", async () => {
    const me = { name: 'agent-1', uid: process.getuid!(), gid: process.getgid!(), home: worktree };

    await expectIntegrationError(agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree, runAs: me }), 'unauthorized');

    expect(callsIn(worktree)).toEqual([]);
  });

  it('tells the pid of claude as soon as it starts', async () => {
    scriptRun(worktree, { stdout: succeeding() });
    const pids: number[] = [];

    await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree, onSpawn: (pid) => pids.push(pid) });

    expect(pids).toHaveLength(1);
  });
});

describe('a run that ends badly', () => {
  it('is a failed result, with what claude said last', async () => {
    scriptRun(worktree, { stdout: [fx.init('s'), fx.says('The tests do not compile.')], exitCode: 1 });

    const result = await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree });

    expect(result.status).toBe('failed');
    expect(result.error).toContain('The tests do not compile.');
  });

  it('keeps stderr when there is one', async () => {
    scriptRun(worktree, { stderr: ['Error: no such file'], exitCode: 2 });

    const result = await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree });

    expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('Error: no such file') });
  });

  it('is timed_out when it goes past the time the task gives it', async () => {
    scriptRun(worktree, { stdout: [fx.init('s')], sleepMs: 5_000 });

    const result = await agentFor().run({ runId: 'run-1', prompt: 'do it', maxDurationMs: 200 }, { path: worktree });

    expect(result.status).toBe('timed_out');
  });

  it("is unsupported when claude can't start here", async () => {
    await expectIntegrationError(
      agentFor({ command: join(worktree, 'missing-claude') }).run({ runId: 'run-1', prompt: 'do it' }, { path: worktree }),
      'unsupported',
    );
  });
});

describe('the quota', () => {
  it('cut halfway by claude saying rejected: quota_exhausted until its reset, and the next run never starts', async () => {
    const resetsAt = new Date(Date.now() + 3 * 3600_000);
    resetsAt.setUTCMilliseconds(0);
    scriptRun(worktree, { stdout: [fx.init('s'), fx.rejectedEvent(resetsAt.toISOString())], exitCode: 1 });
    const agent = agentFor();

    const error = await expectIntegrationError(agent.run({ runId: 'run-1', prompt: 'do it' }, { path: worktree }), 'quota_exhausted');
    const again = await expectIntegrationError(agent.run({ runId: 'run-2', prompt: 'do it' }, { path: worktree }), 'quota_exhausted');

    expect(error.resetAt?.getTime()).toBe(resetsAt.getTime());
    expect(again.resetAt?.getTime()).toBe(resetsAt.getTime());
    expect(callsIn(worktree)).toHaveLength(1);
    expect(await agent.quota()).toEqual({ exhausted: true, used: 1, resetAt: resetsAt });
  });

  it("cut by the message claude makes up for the API's 429: quota_exhausted, until the window it names resets", async () => {
    await recordRateLimit(
      '/x/.claude-northwind',
      JSON.parse(fx.rateLimitEvent({ fiveHour: 0.98, sevenDay: 0.5, resetsFiveHour: '2099-01-01T05:00:00Z', resetsSevenDay: '2099-01-05T00:00:00Z' }))
        .rate_limit_info,
    );
    scriptRun(worktree, {
      stdout: [fx.init('s'), fx.syntheticLimit(), fx.result({ text: "You've hit your session limit", sessionId: 's', isError: true })],
      exitCode: 1,
    });

    const error = await expectIntegrationError(agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree }), 'quota_exhausted');

    expect(error.resetAt?.toISOString()).toBe('2099-01-01T05:00:00.000Z');
    expect(await quotaFor(claudeQuotaKey('northwind'))).toMatchObject({ state: 'exhausted', window: 'five_hour' });
  });

  it('turned down by its gateway (#1302): quota_exhausted, tried again in half an hour', async () => {
    // Arrange
    tokens.gateways.northwind = { baseUrl: 'https://gateway.example.com', key: 'sk-prueba' };
    scriptRun(worktree, {
      stdout: [fx.init('s'), fx.result({ text: 'API Error: 400 Budget has been exceeded! Current cost: 50.1, Max budget: 50', sessionId: 's', isError: true })],
      exitCode: 1,
    });
    const agent = agentFor();

    // Act
    const error = await expectIntegrationError(agent.run({ runId: 'run-1', prompt: 'do it' }, { path: worktree }), 'quota_exhausted');

    // Assert
    expect(error.resetAt!.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(await quotaFor(claudeQuotaKey('northwind'))).toMatchObject({ state: 'exhausted' });
    await expectIntegrationError(agent.run({ runId: 'run-2', prompt: 'do it' }, { path: worktree }), 'quota_exhausted');
    expect(callsIn(worktree)).toHaveLength(1);
    delete tokens.gateways.northwind;
  });

  it('without a working login (#921): unauthorized, and the account waits for a new token', async () => {
    scriptRun(worktree, {
      stdout: [fx.init('s'), fx.result({ text: 'Invalid API key · Please run /login', sessionId: 's', isError: true })],
      exitCode: 1,
    });
    const agent = agentFor();

    const error = await expectIntegrationError(agent.run({ runId: 'run-1', prompt: 'do it' }, { path: worktree }), 'unauthorized');

    expect(error.message).toContain('claude setup-token');
    expect(error.resetAt).not.toBeNull();
    expect(await quotaFor(claudeQuotaKey('northwind'))).toMatchObject({ state: 'exhausted', reason: 'login' });
    await expectIntegrationError(agent.run({ runId: 'run-2', prompt: 'do it' }, { path: worktree }), 'unauthorized');
    expect(callsIn(worktree)).toHaveLength(1);
  });

  it("a call aside (#994) without a working login fails, but the account doesn't wait", async () => {
    scriptRun(worktree, {
      stdout: [fx.init('s'), fx.result({ text: 'Not logged in · Please run /login', sessionId: 's', isError: true })],
      exitCode: 1,
    });

    const error = await expectIntegrationError(agentFor().run({ runId: 'commit', prompt: 'el asunto', aside: true }, { path: worktree }), 'unauthorized');

    expect(error.resetAt).toBeNull();
    expect((await quotaFor(claudeQuotaKey('northwind'))).state).not.toBe('exhausted');
  });

  it("isn't a login lost when the agent itself wrote about an invalid API key", async () => {
    scriptRun(worktree, { stdout: [fx.init('s'), fx.says('The client sends an invalid API key here.')], exitCode: 1 });

    const result = await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree });

    expect(result.status).toBe('failed');
  });

  it("isn't a quota hit when the agent itself wrote about a usage limit", async () => {
    scriptRun(worktree, { stdout: [fx.init('s'), fx.says('The usage limit of the API is documented here.')], exitCode: 1 });

    const result = await agentFor().run({ runId: 'run-1', prompt: 'do it' }, { path: worktree });

    expect(result.status).toBe('failed');
  });

  it('is unknown to quota() until a run measures it', async () => {
    expect(await agentFor().quota()).toEqual({ exhausted: false, used: null, resetAt: null });
  });
});

describe('the actor', () => {
  it('is a service account by default, and the dev with a personal agent', () => {
    expect(agentFor().actor).toMatchObject({ profile: 'service_account', distinctActor: true, identity: { id: 'northwind' } });
    expect(agentFor({ profile: 'personal' }).actor).toMatchObject({ profile: 'personal', distinctActor: false });
  });
});
