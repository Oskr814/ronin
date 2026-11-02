import { beforeEach, describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('../config/config.js', () => {
  const config = {
    claudeCommand: 'claude',
    claudeConfigDir: '',
    agentTaskTimeoutMs: 30_000,
    githubToken: 'fake-token',
    agentModel: 'opus',
    agentEffort: 'high',
  };
  return { config, defaultAgentModel: () => config.agentModel, defaultAgentEffort: () => config.agentEffort };
});

class FakeChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
}

let fakeChild: FakeChildProcess;
const spawn = vi.fn((..._args: unknown[]) => fakeChild);
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawn(...args),
}));

const tokens = vi.hoisted(() => ({ byAccount: {} as Record<string, string> }));
vi.mock('./claude-tokens.js', () => ({ claudeAccountToken: async (account: string) => tokens.byAccount[account] ?? null }));
const runConfig = vi.hoisted(() => ({ make: vi.fn(), keep: vi.fn(), remove: vi.fn() }));
vi.mock('./run-config.js', () => ({
  makeRunConfigDir: (...args: unknown[]) => runConfig.make(...args),
  keepRunSessions: (...args: unknown[]) => runConfig.keep(...args),
  removeRunConfigDir: (...args: unknown[]) => runConfig.remove(...args),
}));

const {
  runClaudeHeadless,
  ClaudeUsageLimitError,
  ClaudeNoSessionError,
  ClaudeTimeoutError,
  ClaudeTokenMissingError,
  claudeHeadlessArgs,
  HEADLESS_DISALLOWED_TOOLS,
  sealedAgentEnv,
  streamSteps,
} = await import('./claude-runner.js');
const { config } = await import('../config/config.js');
// The mock above is a plain object; the real config is typed read-only.
const mutableConfig = config as { agentModel: string; agentEffort: string };
const { withActiveRepo } = await import('../agents/repo-context.js');
const { readAccountUsage } = await import('./claude-usage.js');

function emitStdout(child: FakeChildProcess, text: string): void {
  child.stdout.emit('data', Buffer.from(`${text}\n`));
}

function runInRepo(cwd: string, prompt: string, label: string): Promise<string> {
  return withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, () => runClaudeHeadless(cwd, prompt, label));
}

// What claude -p prints when the quota runs out: the notice as an assistant
// message it makes up itself (model <synthetic>), and the same text as the
// error of its result (#382, #508).
const synthetic = (text: string) => JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text }] } });
const failedResult = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: text });

async function runEmitting(lines: string[], code = 1): Promise<unknown> {
  fakeChild = new FakeChildProcess();
  spawn.mockClear();
  const promise = runInRepo('/tmp/wt', 'prompt', 'label');
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
  for (const line of lines) emitStdout(fakeChild, line);
  fakeChild.emit('close', code);
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe('runClaudeHeadless usage-limit detection', () => {
  it('throws ClaudeUsageLimitError when the notice is a bare non-JSON stdout line', async () => {
    const error = await runEmitting(["You've hit your monthly spend limit · raise it at claude.ai/settings/usage"]);

    expect(error).toBeInstanceOf(ClaudeUsageLimitError);
  });

  it("also reads a subscription's session and weekly limits as the usage limit, with the window", async () => {
    const session = await runEmitting([
      synthetic("You've hit your session limit · resets 6:10am (UTC)"),
      failedResult("You've hit your session limit · resets 6:10am (UTC)"),
    ]);
    const weekly = await runEmitting([synthetic("You've hit your weekly limit · resets Oct 27")]);

    expect(session).toBeInstanceOf(ClaudeUsageLimitError);
    expect((session as InstanceType<typeof ClaudeUsageLimitError>).window).toBe('five_hour');
    expect(weekly).toBeInstanceOf(ClaudeUsageLimitError);
    expect((weekly as InstanceType<typeof ClaudeUsageLimitError>).window).toBe('seven_day');
  });

  it('reads the notice from the error of the result alone', async () => {
    const error = await runEmitting([failedResult("You've hit your session limit · resets 6:10am (UTC)")]);

    expect(error).toBeInstanceOf(ClaudeUsageLimitError);
  });

  it("is not a quota hit when it's the agent who wrote about a usage limit and the run failed for something else", async () => {
    const agentText = JSON.stringify({
      type: 'assistant',
      message: { model: 'claude-opus-4', content: [{ type: 'text', text: 'El endpoint devuelve 429 cuando el cliente pasa su usage limit; agrego el test.' }] },
    });

    const error = await runEmitting([agentText, failedResult('API Error: 500 Internal Server Error')]);

    expect(error).not.toBeInstanceOf(ClaudeUsageLimitError);
    expect((error as Error).message).toContain('claude exited with code 1');
  });

  it('nor when a result that went well mentions one', async () => {
    const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Listo: el límite ahora dice "usage limit".' });

    const error = await runEmitting([result], 1);

    expect(error).not.toBeInstanceOf(ClaudeUsageLimitError);
  });

  it('gives the reset of the window that ran out: the week, from a rejected rate_limit_event', async () => {
    const rejected = JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        resetsAt: 4102444800,
        unifiedWindows: { five_hour: { utilization: 0.3, resetsAt: 4102400000 }, seven_day: { utilization: 1, resetsAt: 4102444800 } },
      },
    });

    const error = await runEmitting([rejected, synthetic("You've hit your usage limit")]);

    expect(error).toBeInstanceOf(ClaudeUsageLimitError);
    expect(error).toMatchObject({ window: 'seven_day', resetAt: new Date(4102444800 * 1000).toISOString() });
  });

  it("without a window named, takes the fullest of the run's own windows", async () => {
    const allowed = JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        unifiedWindows: { five_hour: { utilization: 0.97, resetsAt: 4102400000 }, seven_day: { utilization: 0.4, resetsAt: 4102444800 } },
      },
    });

    const error = await runEmitting([allowed, "You've hit your usage limit"]);

    expect(error).toMatchObject({ window: 'five_hour', resetAt: new Date(4102400000 * 1000).toISOString() });
  });

  it('takes the reset of the older notice that carries it', async () => {
    const error = await runEmitting([synthetic('Claude AI usage limit reached|4102444800')]);

    expect(error).toMatchObject({ resetAt: new Date(4102444800 * 1000).toISOString() });
  });
});

describe('claudeHeadlessArgs', () => {
  it('pins the model and effort instead of inheriting the shared Claude config', () => {
    const args = claudeHeadlessArgs('do it');
    expect(args.slice(0, 2)).toEqual(['-p', 'do it']);
    expect(args.join(' ')).toContain('--model opus');
    expect(args.join(' ')).toContain('--effort high');
  });

  it('leaves them to the Claude config when set empty', () => {
    const saved = { model: mutableConfig.agentModel, effort: mutableConfig.agentEffort };
    mutableConfig.agentModel = '';
    mutableConfig.agentEffort = '';
    try {
      const args = claudeHeadlessArgs('do it');
      expect(args).not.toContain('--model');
      expect(args).not.toContain('--effort');
    } finally {
      mutableConfig.agentModel = saved.model;
      mutableConfig.agentEffort = saved.effort;
    }
  });

  it('leaves a plain call without any tool or MCP server', () => {
    const args = claudeHeadlessArgs('do it', { noTools: true });
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
  });

  // A pending wakeup keeps `claude -p` alive after the agent is done
  // (contoso#517).
  it('never lets an agent schedule work for later', () => {
    const args = claudeHeadlessArgs('do it', { pluginDir: '/plugin' });
    const at = args.indexOf('--disallowedTools');
    expect(args.slice(at + 1, at + 1 + HEADLESS_DISALLOWED_TOOLS.length)).toEqual(HEADLESS_DISALLOWED_TOOLS);
    expect(HEADLESS_DISALLOWED_TOOLS).toContain('ScheduleWakeup');
    expect(args[at + 1 + HEADLESS_DISALLOWED_TOOLS.length]).toMatch(/^--/);
  });

  it('passes an MCP config, and only that one', () => {
    const args = claudeHeadlessArgs('do it', { mcpConfigFile: '/tmp/mcp.json' });
    expect(args.join(' ')).toContain('--mcp-config /tmp/mcp.json --strict-mcp-config');
    expect(claudeHeadlessArgs('do it')).not.toContain('--mcp-config');
  });

  it("keeps out the account's own MCP servers on every run", () => {
    expect(claudeHeadlessArgs('do it')).toContain('--strict-mcp-config');
    expect(claudeHeadlessArgs('do it', { noTools: true }).filter((a) => a === '--strict-mcp-config')).toHaveLength(1);
  });

  it("loads ronin's skills without the product repo's settings", () => {
    const args = claudeHeadlessArgs('do it', { pluginDir: '/app/plugin' });
    expect(args.join(' ')).toContain('--plugin-dir /app/plugin --setting-sources user');
    expect(claudeHeadlessArgs('do it')).not.toContain('--plugin-dir');
  });
});

describe("runClaudeHeadless as the agent's user", () => {
  const user = { name: 'agent-cuenta', uid: 1500, gid: 1500, home: '/home/agent' };
  const REPO = { productRepo: 'acme/tienda', productRepoPath: '/tmp/x', claudeConfigDir: '/claude/cuenta' };
  const spawned = () => spawn.mock.calls.at(-1)![2] as { env: NodeJS.ProcessEnv; uid?: number; gid?: number };
  const runAs = (opts: Record<string, unknown> = {}) =>
    withActiveRepo(REPO, () => runClaudeHeadless('/tmp', 'hi', 'test', { runAs: user, sealedEnv: {}, ...opts }));

  beforeEach(() => {
    spawn.mockClear();
    runConfig.make.mockReset().mockResolvedValue('/home/.ronin-claude-runs/agent-cuenta-1');
    runConfig.keep.mockReset().mockResolvedValue(undefined);
    runConfig.remove.mockReset().mockResolvedValue(undefined);
    tokens.byAccount = { cuenta: 'sk-ant-oat01-inventado' };
  });

  it("goes on the account's token, in a Claude config of its own, with its ids", async () => {
    fakeChild = new FakeChildProcess();

    const running = runAs();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    fakeChild.emit('close', 0);
    await running;

    expect(runConfig.make).toHaveBeenCalledWith(user, 'cuenta', undefined);
    expect(spawned()).toMatchObject({ uid: 1500, gid: 1500 });
    expect(spawned().env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-inventado');
    expect(spawned().env.CLAUDE_CONFIG_DIR).toBe('/home/.ronin-claude-runs/agent-cuenta-1');
    expect(JSON.stringify(spawned().env)).not.toContain('/claude/cuenta');
  });

  it('keeps its session and deletes its config however it ends', async () => {
    fakeChild = new FakeChildProcess();
    let running = runAs();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    fakeChild.emit('close', 1);
    await expect(running).rejects.toThrow(/exited with code 1/);

    expect(runConfig.keep).toHaveBeenCalledWith('/home/.ronin-claude-runs/agent-cuenta-1', 'cuenta');
    expect(runConfig.remove).toHaveBeenCalledWith('/home/.ronin-claude-runs/agent-cuenta-1');

    vi.useFakeTimers();
    try {
      spawn.mockClear();
      runConfig.remove.mockClear();
      fakeChild = new FakeChildProcess();
      (fakeChild as unknown as { kill: () => void }).kill = () => fakeChild.emit('close', null);
      running = runAs();
      const timedOut = expect(running).rejects.toBeInstanceOf(ClaudeTimeoutError);
      await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(30_000);
      await timedOut;
    } finally {
      vi.useRealTimers();
    }

    expect(runConfig.remove).toHaveBeenCalledTimes(1);
  });

  it('resumes with the session copied into its config', async () => {
    fakeChild = new FakeChildProcess();

    const running = runAs({ resume: 's1', apiKey: 'sk-of-the-repo' });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    fakeChild.emit('close', 0);
    await running;

    expect(runConfig.make).toHaveBeenCalledWith(user, 'cuenta', 's1');
  });

  it("needs no token on the API fallback's key", async () => {
    tokens.byAccount = {};
    fakeChild = new FakeChildProcess();

    const running = runAs({ apiKey: 'sk-of-the-repo' });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    fakeChild.emit('close', 0);
    await running;

    expect(spawned().env.ANTHROPIC_API_KEY).toBe('sk-of-the-repo');
    expect(spawned().env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(spawned().env.CLAUDE_CONFIG_DIR).toBe('/home/.ronin-claude-runs/agent-cuenta-1');
  });

  it("doesn't start without the account's token, and says what to do", async () => {
    tokens.byAccount = {};

    const running = runAs();

    await expect(running).rejects.toBeInstanceOf(ClaudeTokenMissingError);
    await expect(running).rejects.toThrow(/«cuenta» no tiene token.*claude setup-token.*Ajustes → Cuentas de Claude/);
    expect(spawn).not.toHaveBeenCalled();
    expect(runConfig.make).not.toHaveBeenCalled();
  });

  it("runs as root on the account's own config, as before", async () => {
    fakeChild = new FakeChildProcess();

    const running = withActiveRepo(REPO, () => runClaudeHeadless('/tmp', 'hi', 'test'));
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    fakeChild.emit('close', 0);
    await running;

    expect(spawned().env.CLAUDE_CONFIG_DIR).toBe('/claude/cuenta');
    expect(spawned()).not.toHaveProperty('uid');
    expect(runConfig.make).not.toHaveBeenCalled();
  });
});

describe('sealedAgentEnv', () => {
  it("keeps what the tools need and none of ronin's secrets nor Docker", () => {
    const env = sealedAgentEnv(
      {
        PATH: '/usr/bin',
        HOME: '/root',
        DOCKER_HOST: 'tcp://localhost:2376',
        DATABASE_URL: 'postgres://x',
        RONIN_GITHUB_TOKEN: 'secret',
        GMAIL_APP_PASSWORD: 'secret',
      },
      { RONIN_ACTIONS_URL: 'http://127.0.0.1:1', PATH: '/app/bin:/usr/bin' },
    );
    // Not Docker either: the services of its tests go through ronin's actions.
    expect(env).toEqual({ PATH: '/app/bin:/usr/bin', HOME: '/root', RONIN_ACTIONS_URL: 'http://127.0.0.1:1' });
  });
});

describe('runClaudeHeadless run record and usage', () => {
  it('hands every step and the final totals to the sink, as they stream', async () => {
    fakeChild = new FakeChildProcess();
    const sink = { step: vi.fn(), result: vi.fn() };
    const promise = withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, () => runClaudeHeadless('/tmp/wt', 'prompt', 'label', {}, sink));
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    emitStdout(
      fakeChild,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Leo el issue' },
            { type: 'tool_use', name: 'Bash', input: { command: 'pnpm test' } },
          ],
        },
      }),
    );
    emitStdout(
      fakeChild,
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: '1 test falla' }] }] },
      }),
    );
    emitStdout(
      fakeChild,
      JSON.stringify({
        type: 'result',
        result: 'listo',
        session_id: 's1',
        total_cost_usd: 0.5,
        num_turns: 4,
        usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      }),
    );
    fakeChild.emit('close', 0);

    await expect(promise).resolves.toBe('listo');
    expect(sink.step.mock.calls.map(([step]) => step)).toEqual([
      { kind: 'text', text: 'Leo el issue' },
      { kind: 'tool', name: 'Bash', summary: '$ pnpm test' },
      { kind: 'tool_error', text: '1 test falla' },
    ]);
    expect(sink.result).toHaveBeenCalledWith({
      sessionId: 's1',
      costUsd: 0.5,
      numTurns: 4,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheCreationTokens: 40,
    });
  });

  it("keeps the account's usage from the rate_limit_event", async () => {
    fakeChild = new FakeChildProcess();
    const promise = runInRepo('/tmp/wt', 'prompt', 'label');
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    emitStdout(
      fakeChild,
      JSON.stringify({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 1792116600 }, seven_day: { utilization: 0.17, resetsAt: 1792544400 } },
        },
      }),
    );
    fakeChild.emit('close', 0);
    await promise;
    expect(readAccountUsage('default')).toMatchObject({ fiveHour: { utilization: 0.4 }, sevenDay: { utilization: 0.17 } });
  });

  it('marks the account out of quota when the run hits the usage limit', async () => {
    fakeChild = new FakeChildProcess();
    const promise = runInRepo('/tmp/wt', 'prompt', 'label');
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    emitStdout(fakeChild, "You've hit your usage limit");
    fakeChild.emit('close', 1);
    await expect(promise).rejects.toBeInstanceOf(ClaudeUsageLimitError);
    expect(readAccountUsage('default')).toHaveProperty('limitHitAt');
  });
});

describe('runClaudeHeadless when claude fails', () => {
  it('says why with what claude said last when stderr has nothing', async () => {
    fakeChild = new FakeChildProcess();
    const promise = runInRepo('/tmp/wt', 'prompt', 'label');
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());

    emitStdout(
      fakeChild,
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'API Error: the safeguards flagged this message.' }] } }),
    );
    fakeChild.emit('close', 1);

    await expect(promise).rejects.toThrow('claude exited with code 1: API Error: the safeguards flagged this message.');
  });

  it('keeps stderr when there is one', async () => {
    fakeChild = new FakeChildProcess();
    const promise = runInRepo('/tmp/wt', 'prompt', 'label');
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());

    emitStdout(fakeChild, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Leo el diff.' }] } }));
    fakeChild.stderr.emit('data', Buffer.from('Error: no such file\n'));
    fakeChild.emit('close', 2);

    await expect(promise).rejects.toThrow('claude exited with code 2: Error: no such file');
  });
});

describe('runClaudeHeadless on an API key (#421)', () => {
  const spawnedEnv = () => (spawn.mock.calls.at(-1)![2] as { env: NodeJS.ProcessEnv }).env;

  it('puts the key in its environment, and only when the run asks for one', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-of-ronin';
    try {
      fakeChild = new FakeChildProcess();
      let promise = runInRepo('/tmp/wt', 'prompt', 'label');
      await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
      fakeChild.emit('close', 0);
      await promise;
      expect(spawnedEnv()).not.toHaveProperty('ANTHROPIC_API_KEY');

      spawn.mockClear();
      fakeChild = new FakeChildProcess();
      promise = withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, () =>
        runClaudeHeadless('/tmp/wt', 'prompt', 'label', { apiKey: 'sk-of-the-repo' }),
      );
      await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
      fakeChild.emit('close', 0);
      await promise;
      expect(spawnedEnv().ANTHROPIC_API_KEY).toBe('sk-of-the-repo');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it('resumes the session with its budget', () => {
    const args = claudeHeadlessArgs('sigue', { resume: 's1', model: 'sonnet', maxBudgetUsd: 12.5 });
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual(['--resume', 's1']);
    expect(args.slice(args.indexOf('--max-budget-usd'), args.indexOf('--max-budget-usd') + 2)).toEqual(['--max-budget-usd', '12.5']);
    expect(claudeHeadlessArgs('p')).not.toContain('--resume');
    expect(claudeHeadlessArgs('p')).not.toContain('--max-budget-usd');
  });

  it('reads a spent budget as the usage limit, without marking the account out of quota', async () => {
    fakeChild = new FakeChildProcess();
    const promise = withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a', claudeConfigDir: '/tmp/.claude-apionly' }, () =>
      runClaudeHeadless('/tmp/wt', 'prompt', 'label', { apiKey: 'k', maxBudgetUsd: 1 }),
    );
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    emitStdout(
      fakeChild,
      JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 1.2, errors: ['Reached maximum budget ($1)'] }),
    );
    fakeChild.emit('close', 1);
    await expect(promise).rejects.toBeInstanceOf(ClaudeUsageLimitError);
    expect(readAccountUsage('apionly')).toBeNull();
  });

  it('reads a spent credit balance as the usage limit', async () => {
    fakeChild = new FakeChildProcess();
    const promise = runInRepo('/tmp/wt', 'prompt', 'label');
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    emitStdout(fakeChild, 'API Error: 400 Your credit balance is too low to access the Anthropic API.');
    fakeChild.emit('close', 1);
    await expect(promise).rejects.toBeInstanceOf(ClaudeUsageLimitError);
  });

  it('says so when the session to resume is gone', async () => {
    fakeChild = new FakeChildProcess();
    const promise = withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, () => runClaudeHeadless('/tmp/wt', 'sigue', 'label', { resume: 'gone' }));
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    fakeChild.stderr.emit('data', Buffer.from('No conversation found with session ID: gone\n'));
    fakeChild.emit('close', 1);
    await expect(promise).rejects.toBeInstanceOf(ClaudeNoSessionError);
  });

  it('hands the session over as soon as the run starts', async () => {
    fakeChild = new FakeChildProcess();
    const sink = { step: vi.fn(), result: vi.fn() };
    const promise = withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, () => runClaudeHeadless('/tmp/wt', 'prompt', 'label', {}, sink));
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    emitStdout(fakeChild, JSON.stringify({ type: 'system', subtype: 'init', session_id: 's9' }));
    fakeChild.emit('close', 0);
    await promise;
    expect(sink.result).toHaveBeenCalledWith({ sessionId: 's9' });
  });
});

describe('streamSteps', () => {
  it('sums up a subagent by what it was asked, not its raw input', () => {
    const event = {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Task', input: { description: 'worker de tests', prompt: 'largo…' } }] },
    };
    expect(streamSteps(event)).toEqual([{ kind: 'tool', name: 'Task', summary: 'worker de tests' }]);
  });
});
