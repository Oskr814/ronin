import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry is in the database (#831).
useTestDb(['quotas']);

const { describeAgentContract } = await import('@platform/integrations/contract-tests/agent.js');
const { expectIntegrationError } = await import('@platform/integrations/contract-tests/common.js');
const { quotaFor, recordQuota } = await import('@platform/quotas/quotas.js');
const { CodexAgent } = await import('./agent.js');
const { codexQuotaKey } = await import('./quota.js');
const { codexCallsIn, ev, installFakeCodex, scriptCodex } = await import('./simulator/fake-codex.js');

// The Codex agent against a fake `codex` (simulator/fake-codex.ts), with an
// account whose login is a CODEX_HOME of its own.

const command = installFakeCodex();
let worktree: string;
let accountHome: string;

beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-codex-agent-logs-'));
  worktree = mkdtempSync(join(tmpdir(), 'ronin-codex-agent-wt-'));
  accountHome = mkdtempSync(join(tmpdir(), 'ronin-codex-account-'));
  writeFileSync(join(accountHome, 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'inventado' }, last_refresh: '2026-12-01T00:00:00Z' }));
});

afterEach(() => {
  vi.useRealTimers();
});

function agentFor(opts: Partial<ConstructorParameters<typeof CodexAgent>[0]> = {}) {
  return new CodexAgent({
    connectionId: 'conn-codex',
    account: 'equipo',
    codexHome: accountHome,
    command,
    baseEnv: { PATH: process.env.PATH, HOME: '/root', NODE_ENV: 'production', OPENAI_API_KEY: 'sk-inventada', RONIN_SECRET: 'not-for-agents' },
    ...opts,
  });
}

function succeeding(threadId = 'thread-1'): string[] {
  return [
    ev.thread(threadId),
    ev.turnStarted(),
    ev.says('Reviso el cambio.', 'i1'),
    ev.runs('bash -lc "pnpm test"'),
    ev.ran('bash -lc "pnpm test"', 0),
    ev.says('{"ok":true}', 'i3'),
    ev.turnCompleted(),
  ];
}

function plugin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ronin-codex-plugin-'));
  mkdirSync(join(dir, 'skills', 'implement'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'implement', 'SKILL.md'), '---\nname: implement\ndescription: Implementa\n---\nPasos.\n');

  return dir;
}

describeAgentContract('codex', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'ronin-codex-contract-'));
  scriptCodex(wt, { stdout: succeeding() });

  return {
    integration: agentFor({ capabilities: { actions: false } }),
    workspace: { path: wt },
    task: () => ({ runId: 'run-1', prompt: 'hazlo' }),
    world: {
      exhaustQuota: async () => {
        const resetAt = new Date(Date.now() + 5 * 3600_000);
        await recordQuota({
          resource: codexQuotaKey('equipo'),
          state: 'exhausted',
          source: 'codex-run',
          measuredAt: new Date().toISOString(),
          resetAt: resetAt.toISOString(),
        });
        return resetAt;
      },
    },
  };
});

describe('a Codex run that goes well', () => {
  it('answers with its last message and its session, and streams its steps and totals', async () => {
    // Arrange
    scriptCodex(worktree, { stdout: succeeding('thread-7') });
    const steps: unknown[] = [];
    const stats: unknown[] = [];

    // Act
    const result = await agentFor().run({ runId: 'run-1', prompt: 'hazlo', onStep: (s) => steps.push(s), onStats: (s) => stats.push(s) }, { path: worktree });

    // Assert
    expect(result).toMatchObject({ status: 'succeeded', output: '{"ok":true}', transcriptRef: 'thread-7' });
    expect(steps).toEqual([
      { kind: 'text', text: 'Reviso el cambio.' },
      { kind: 'tool', name: 'Bash', summary: '$ bash -lc "pnpm test"' },
      { kind: 'text', text: '{"ok":true}' },
    ]);
    expect(stats).toContainEqual({ sessionId: 'thread-7' });
    expect(stats).toContainEqual(expect.objectContaining({ inputTokens: 1000, outputTokens: 100, cacheReadTokens: 800, numTurns: 1 }));
  });

  it('turns the task into codex exec: the prompt on stdin, the model and effort, without sandbox', async () => {
    // Arrange
    scriptCodex(worktree, { stdout: succeeding() });

    // Act
    await agentFor({ models: { opus: 'gpt-inventado' } }).run({ runId: 'r', prompt: 'el pedido', model: 'opus', effort: 'high' }, { path: worktree });

    // Assert
    const [call] = codexCallsIn(worktree);
    expect(call!.argv).toEqual(['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '--model', 'gpt-inventado', '-']);
    expect(call!.stdin).toBe('el pedido');
    expect(call!.home.config).toContain('model_reasoning_effort = "high"');
  });

  it("drops a Claude model name the account doesn't map: codex runs its own", async () => {
    // Arrange
    scriptCodex(worktree, { stdout: succeeding() });

    // Act
    await agentFor().run({ runId: 'r', prompt: 'x', model: 'sonnet' }, { path: worktree });

    // Assert
    expect(codexCallsIn(worktree)[0]!.argv).not.toContain('--model');
  });

  it('runs a plain call to the model read-only, without skills or subagents', async () => {
    // Arrange
    scriptCodex(worktree, { stdout: succeeding() });

    // Act
    await agentFor().run({ runId: 'r', prompt: 'x', tools: 'none', pluginDir: plugin() }, { path: worktree });

    // Assert
    const [call] = codexCallsIn(worktree);
    expect(call!.argv).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(call!.home.config).toContain('sandbox_mode = "read-only"');
    expect(call!.home.skills).toEqual([]);
  });

  it("goes on with a conversation's session in the directory it keeps, without leaving the login there", async () => {
    // Arrange
    const kept = mkdtempSync(join(tmpdir(), 'ronin-codex-kept-'));
    scriptCodex(worktree, { stdout: succeeding('thread-2') });

    // Act
    await agentFor().run({ runId: 'r', prompt: 'sigue', session: { resume: 'thread-1', fork: true, dir: kept } }, { path: worktree });

    // Assert
    const [call] = codexCallsIn(worktree);
    expect(call!.argv.slice(0, 3)).toEqual(['exec', 'fork', 'thread-1']);
    expect(call!.env.CODEX_HOME).toBe(kept);
    expect(call!.home.auth).toBe(true);
    expect(readFileSync(join(kept, 'config.toml'), 'utf8')).toContain('approval_policy = "never"');
    expect(() => readFileSync(join(kept, 'auth.json'))).toThrow();
  });
});

describe("a Codex run's tokens, on a session that goes on", () => {
  // codex counts a session from its beginning: 1000 in, 100 out and 800
  // cached (succeeding) are the total, with what it had used before.
  it.each([{ fork: true }, {}])('counts only its own, not what the session had used before (%o)', async (how) => {
    // Arrange
    const kept = mkdtempSync(join(tmpdir(), 'ronin-codex-kept-'));
    const day = join(kept, 'sessions', '2026', '01', '02');
    mkdirSync(day, { recursive: true });
    const count = (input: number, output: number, cached: number) =>
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, output_tokens: output, cached_input_tokens: cached } } },
      });
    writeFileSync(join(day, 'rollout-2026-01-02T00-00-00-thread-1.jsonl'), [count(100, 10, 50), count(700, 60, 600), '{"type":"otro"}', ''].join('\n'));
    scriptCodex(worktree, { stdout: succeeding('thread-2') });
    const stats: unknown[] = [];

    // Act
    await agentFor().run(
      { runId: 'r', prompt: 'sigue', session: { resume: 'thread-1', ...how, dir: kept }, onStats: (s) => stats.push(s) },
      { path: worktree },
    );

    // Assert
    expect(stats).toContainEqual(expect.objectContaining({ inputTokens: 300, outputTokens: 40, cacheReadTokens: 200 }));
  });
});

describe("a Codex run's CODEX_HOME", () => {
  it("has the account's login, ronin's skills as ronin:<skill>, the task's subagents and MCP servers", async () => {
    // Arrange
    const files = mkdtempSync(join(tmpdir(), 'ronin-codex-files-'));
    writeFileSync(
      join(files, 'agents.json'),
      JSON.stringify({ seguridad: { description: 'Revisa seguridad', prompt: 'Lee el diff.', tools: ['Read'], model: 'sonnet' } }),
    );
    writeFileSync(join(files, 'mcp.json'), JSON.stringify({ mcpServers: { desktop: { command: 'npx', args: ['@playwright/mcp'], env: { A: 'b' } } } }));
    scriptCodex(worktree, { stdout: succeeding() });

    // Act
    await agentFor().run(
      { runId: 'r', prompt: 'x', pluginDir: plugin(), subagentsFile: join(files, 'agents.json'), mcpConfigFile: join(files, 'mcp.json'), effort: 'max' },
      { path: worktree },
    );

    // Assert
    const { home, env } = codexCallsIn(worktree)[0]!;
    expect(home.auth).toBe(true);
    expect(home.skills).toEqual(['ronin:implement']);
    expect(home.agents).toEqual(['seguridad.toml']);
    expect(home.config).toContain('[mcp_servers."desktop"]');
    expect(home.config).toContain('args = ["@playwright/mcp"]');
    expect(home.config).toContain('model_reasoning_effort = "max"');
    expect(home.config).toContain('[skills.bundled]\nenabled = false');
    expect(env.CODEX_HOME).not.toBe(accountHome);
  });

  it("is sealed: none of ronin's secrets, nor an OpenAI key that would win over the login", async () => {
    // Arrange
    scriptCodex(worktree, { stdout: succeeding() });

    // Act
    await agentFor().run({ runId: 'r', prompt: 'x' }, { path: worktree, env: { GH_TOKEN: 'ghs_inventado' } });

    // Assert
    const { env } = codexCallsIn(worktree)[0]!;
    expect(env).toMatchObject({ GH_TOKEN: 'ghs_inventado', OPENAI_API_KEY: null, CODEX_API_KEY: null, NODE_ENV: null, RONIN_SECRET: null });
  });

  it('gives the account back the login codex refreshed during the run', async () => {
    // Arrange
    const refreshed = JSON.stringify({ tokens: { refresh_token: 'nuevo' }, last_refresh: '2026-12-09T00:00:00Z' });
    scriptCodex(worktree, { stdout: succeeding() });
    const agent = agentFor({ command: join(mkdtempSync(join(tmpdir(), 'ronin-codex-wrap-')), 'codex') });
    writeFileSync(
      (agent as unknown as { command: string }).command,
      `#!/bin/sh\nprintf '%s' '${refreshed}' > "$CODEX_HOME/auth.json"\nexec ${command} "$@"\n`,
      { mode: 0o755 },
    );

    // Act
    await agent.run({ runId: 'r', prompt: 'x' }, { path: worktree });

    // Assert
    expect(JSON.parse(readFileSync(join(accountHome, 'auth.json'), 'utf8')).tokens.refresh_token).toBe('nuevo');
  });

  it("doesn't run without the account's login: unauthorized", async () => {
    // Arrange
    const empty = mkdtempSync(join(tmpdir(), 'ronin-codex-nologin-'));

    // Act
    const run = agentFor({ codexHome: empty }).run({ runId: 'r', prompt: 'x' }, { path: worktree });

    // Assert
    const error = await expectIntegrationError(run, 'unauthorized');
    expect(error.message).toContain('codex login');
    expect(error.resetAt).not.toBeNull();
  });
});

describe('a Codex run that ends badly', () => {
  it('is a failed result with why its turn failed', async () => {
    // Arrange
    scriptCodex(worktree, { stdout: [ev.thread('t'), ev.turnFailed('el modelo no respondió')], exitCode: 1 });

    // Act
    const result = await agentFor().run({ runId: 'r', prompt: 'x' }, { path: worktree });

    // Assert
    expect(result.status).toBe('failed');
    expect(result.error).toContain('el modelo no respondió');
  });

  it('is timed_out when it goes past its time', async () => {
    // Arrange
    scriptCodex(worktree, { stdout: [ev.thread('t')], sleepMs: 5_000 });

    // Act
    const result = await agentFor().run({ runId: 'r', prompt: 'x', maxDurationMs: 300 }, { path: worktree });

    // Assert
    expect(result.status).toBe('timed_out');
  });

  it('cut by the usage limit: quota_exhausted until the reset it says, and the next run never starts', async () => {
    // Arrange
    scriptCodex(worktree, { stdout: [ev.thread('t'), ev.turnFailed("You've hit your usage limit. Try again in 2 hours.")], exitCode: 1 });
    const agent = agentFor();
    const before = Date.now();

    // Act
    const error = await expectIntegrationError(agent.run({ runId: 'r', prompt: 'x' }, { path: worktree }), 'quota_exhausted');

    // Assert
    expect(error.resetAt!.getTime()).toBeGreaterThanOrEqual(before + 2 * 3600_000 - 1000);
    expect((await quotaFor(codexQuotaKey('equipo'))).state).toBe('exhausted');
    await expectIntegrationError(agent.run({ runId: 'r2', prompt: 'x' }, { path: worktree }), 'quota_exhausted');
    expect(codexCallsIn(worktree)).toHaveLength(1);
  });

  it("measures the account's windows from the run's session (#1004)", async () => {
    // Arrange
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const limits = { limit_id: 'codex', primary: { used_percent: 42, window_minutes: 300, resets_at: reset }, secondary: null, plan_type: 'plus' };
    scriptCodex(worktree, {
      stdout: succeeding('t'),
      session: { id: 't', lines: [{ type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: limits } }] },
    });

    // Act
    await agentFor().run({ runId: 'r', prompt: 'x' }, { path: worktree });

    // Assert
    const quota = await quotaFor(codexQuotaKey('equipo'));
    expect(quota).toMatchObject({ state: 'available', source: 'codex-run', plan: 'plus' });
    expect(quota.windows).toEqual([{ utilization: 0.42, minutes: 300, resetsAt: new Date(reset * 1000).toISOString() }]);
  });

  it('cut by the usage limit after measuring: out until its reset, with the windows it measured (#1004)', async () => {
    // Arrange
    const limits = { limit_id: 'codex', primary: { used_percent: 100, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 } };
    scriptCodex(worktree, {
      stdout: [ev.thread('t'), ev.turnFailed("You've hit your usage limit.")],
      exitCode: 1,
      session: { id: 't', lines: [{ type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } }] },
    });

    // Act
    await expectIntegrationError(agentFor().run({ runId: 'r', prompt: 'x' }, { path: worktree }), 'quota_exhausted');

    // Assert
    const quota = await quotaFor(codexQuotaKey('equipo'));
    expect(quota.state).toBe('exhausted');
    expect(quota.windows).toHaveLength(1);
  });

  it("a call aside (#994) without a working login fails, but the account doesn't wait", async () => {
    // Arrange
    scriptCodex(worktree, {
      stdout: [ev.thread('t'), ev.turnFailed('unexpected status 401 Unauthorized: Your access token could not be refreshed.')],
      exitCode: 1,
    });

    // Act
    const error = await expectIntegrationError(agentFor().run({ runId: 'commit', prompt: 'x', aside: true }, { path: worktree }), 'unauthorized');

    // Assert
    expect(error.resetAt).toBeNull();
    expect((await quotaFor(codexQuotaKey('equipo'))).state).not.toBe('exhausted');
  });

  it('without a working login (#921): unauthorized, the account waits for a new one, and a run that works clears it', async () => {
    // Arrange
    scriptCodex(worktree, {
      stdout: [ev.thread('t'), ev.turnFailed('unexpected status 401 Unauthorized: Your access token could not be refreshed.')],
      exitCode: 1,
    });
    const agent = agentFor();

    // Act
    const error = await expectIntegrationError(agent.run({ runId: 'r', prompt: 'x' }, { path: worktree }), 'unauthorized');

    // Assert
    expect(error.message).toContain('codex login --device-auth');
    const lost = await quotaFor(codexQuotaKey('equipo'));
    expect(lost).toMatchObject({ state: 'exhausted', reason: 'login', resetEstimated: true });
    expect(String(lost.hint)).toContain(`CODEX_HOME=${accountHome}`);
    await expectIntegrationError(agent.run({ runId: 'r2', prompt: 'x' }, { path: worktree }), 'unauthorized');
    expect(codexCallsIn(worktree)).toHaveLength(1);
    await recordQuota({ ...lost, resource: codexQuotaKey('equipo'), state: 'exhausted', resetAt: new Date(Date.now() - 1000).toISOString() } as never);
    scriptCodex(worktree, { stdout: succeeding() });
    await agent.run({ runId: 'r3', prompt: 'x' }, { path: worktree });
    expect((await quotaFor(codexQuotaKey('equipo'))).state).toBe('available');
  });

  it("isn't a quota hit when the agent itself wrote about a usage limit", async () => {
    // Arrange
    scriptCodex(worktree, { stdout: [ev.thread('t'), ev.says('La API documenta su usage limit aquí.')], exitCode: 1 });

    // Act
    const result = await agentFor().run({ runId: 'r', prompt: 'x' }, { path: worktree });

    // Assert
    expect(result.status).toBe('failed');
  });
});

describe("a Codex agent's sessions", () => {
  it('finds a session codex kept by its id, in the directory a conversation keeps', async () => {
    // Arrange
    const kept = mkdtempSync(join(tmpdir(), 'ronin-codex-sessions-'));
    mkdirSync(join(kept, 'sessions', '2026', '12', '09'), { recursive: true });
    writeFileSync(join(kept, 'sessions', '2026', '12', '09', 'rollout-2026-12-09T10-00-00-thread-9.jsonl'), '{}');

    // Act
    const found = await agentFor().sessionKept('thread-9', kept);
    const missing = await agentFor().sessionKept('thread-8', kept);

    // Assert
    expect(found).toBe(true);
    expect(missing).toBe(false);
  });
});
