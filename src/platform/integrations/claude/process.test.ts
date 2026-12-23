import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

class FakeChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
}

let fakeChild: FakeChildProcess;
const spawn = vi.fn((..._args: unknown[]) => fakeChild);
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (...args: unknown[]) => spawn(...args),
}));

const { claudeArgs, HEADLESS_DISALLOWED_TOOLS, sealedAgentEnv, spawnClaude, streamSteps } = await import('./process.js');

// What `claude -p` itself does, under the Claude agent (agent.ts, tested
// with a fake claude in agent.test.ts): how a run's output is read, its
// arguments and its environment.

function emitStdout(child: FakeChildProcess, text: string): void {
  child.stdout.emit('data', Buffer.from(`${text}\n`));
}

// What claude -p prints when the quota runs out: the notice as an assistant
// message it makes up itself (model <synthetic>), and the same text as the
// error of its result (#382, #508).
const synthetic = (text: string) => JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text }] } });
const failedResult = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: text });

async function runEmitting(lines: string[], code = 1) {
  fakeChild = new FakeChildProcess();
  spawn.mockClear();
  const run = spawnClaude({ command: 'claude', cwd: '/tmp/wt', args: claudeArgs('prompt'), env: {}, claudeConfigDir: '', label: 'label', timeoutMs: 30_000 });
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
  for (const line of lines) emitStdout(fakeChild, line);
  fakeChild.emit('close', code);

  return run;
}

describe('a run a person cancelled (#1192)', () => {
  it('stops claude, and never reads as one that went well, whatever it exits with', async () => {
    // Arrange
    fakeChild = new FakeChildProcess();
    const controller = new AbortController();
    const run = spawnClaude({
      command: 'claude',
      cwd: '/tmp/wt',
      args: claudeArgs('prompt'),
      env: {},
      claudeConfigDir: '',
      label: 'label',
      timeoutMs: 30_000,
      signal: controller.signal,
    });

    // Act
    controller.abort();
    fakeChild.emit('close', 0);

    // Assert
    expect(await run).toMatchObject({ kind: 'failed' });
    expect(fakeChild.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  });
});

describe('reading the usage limit off a run', () => {
  it('ends on the limit when the notice is a bare non-JSON stdout line', async () => {
    const outcome = await runEmitting(["You've hit your monthly spend limit · raise it at claude.ai/settings/usage"]);

    expect(outcome.kind).toBe('limit');
  });

  it("also reads a subscription's session and weekly limits as the usage limit, with the window", async () => {
    const session = await runEmitting([
      synthetic("You've hit your session limit · resets 6:10am (UTC)"),
      failedResult("You've hit your session limit · resets 6:10am (UTC)"),
    ]);
    const weekly = await runEmitting([synthetic("You've hit your weekly limit · resets Oct 27")]);

    expect(session).toMatchObject({ kind: 'limit', reset: { window: 'five_hour' } });
    expect(weekly).toMatchObject({ kind: 'limit', reset: { window: 'seven_day' } });
  });

  it('reads the notice from the error of the result alone', async () => {
    const outcome = await runEmitting([failedResult("You've hit your session limit · resets 6:10am (UTC)")]);

    expect(outcome.kind).toBe('limit');
  });

  it("is not a quota hit when it's the agent who wrote about a usage limit and the run failed for something else", async () => {
    const agentText = JSON.stringify({
      type: 'assistant',
      message: { model: 'claude-opus-4', content: [{ type: 'text', text: 'El endpoint devuelve 429 cuando el cliente pasa su usage limit; agrego el test.' }] },
    });

    const outcome = await runEmitting([agentText, failedResult('API Error: 500 Internal Server Error')]);

    expect(outcome).toMatchObject({ kind: 'failed', message: expect.stringContaining('claude exited with code 1') });
  });

  it('nor when a result that went well mentions one', async () => {
    const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Listo: el límite ahora dice "usage limit".' });

    const outcome = await runEmitting([result], 1);

    expect(outcome.kind).toBe('failed');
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

    const outcome = await runEmitting([rejected, synthetic("You've hit your usage limit")]);

    expect(outcome).toMatchObject({ kind: 'limit', reset: { window: 'seven_day', resetAt: new Date(4102444800 * 1000).toISOString() } });
  });

  it("without a window named, takes the fullest of the run's own windows", async () => {
    const allowed = JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        unifiedWindows: { five_hour: { utilization: 0.97, resetsAt: 4102400000 }, seven_day: { utilization: 0.4, resetsAt: 4102444800 } },
      },
    });

    const outcome = await runEmitting([allowed, "You've hit your usage limit"]);

    expect(outcome).toMatchObject({ kind: 'limit', reset: { window: 'five_hour', resetAt: new Date(4102400000 * 1000).toISOString() } });
  });

  it('takes the reset of the older notice that carries it', async () => {
    const outcome = await runEmitting([synthetic('Claude AI usage limit reached|4102444800')]);

    expect(outcome).toMatchObject({ kind: 'limit', reset: { resetAt: new Date(4102444800 * 1000).toISOString() } });
  });
});

describe('claudeArgs', () => {
  it('pins the model and effort it is given, and leaves them to the Claude config when empty', () => {
    const pinned = claudeArgs('do it', { model: 'opus', effort: 'high' }).join(' ');

    const left = claudeArgs('do it', { model: '', effort: '' });

    expect(pinned).toMatch(/^-p do it /);
    expect(pinned).toContain('--model opus');
    expect(pinned).toContain('--effort high');
    expect(left).not.toContain('--model');
    expect(left).not.toContain('--effort');
  });

  it("goes on with the agent's session it is given (#841)", () => {
    const args = claudeArgs('lo nuevo', { resume: 's-1' });

    expect(args.slice(-2)).toEqual(['--resume', 's-1']);
    expect(claudeArgs('do it')).not.toContain('--resume');
  });

  it('leaves a plain call without any tool or MCP server', () => {
    const args = claudeArgs('do it', { noTools: true });
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
  });

  // A pending wakeup keeps `claude -p` alive after the agent is done
  // (contoso#517).
  it('never lets an agent schedule work for later', () => {
    const args = claudeArgs('do it', { pluginDir: '/plugin' });
    const at = args.indexOf('--disallowedTools');
    expect(args.slice(at + 1, at + 1 + HEADLESS_DISALLOWED_TOOLS.length)).toEqual(HEADLESS_DISALLOWED_TOOLS);
    expect(HEADLESS_DISALLOWED_TOOLS).toContain('ScheduleWakeup');
    expect(args[at + 1 + HEADLESS_DISALLOWED_TOOLS.length]).toMatch(/^--/);
  });

  it('passes an MCP config, and only that one', () => {
    const args = claudeArgs('do it', { mcpConfigFile: '/tmp/mcp.json' });
    expect(args.join(' ')).toContain('--mcp-config /tmp/mcp.json --strict-mcp-config');
    expect(claudeArgs('do it')).not.toContain('--mcp-config');
  });

  it("keeps out the account's own MCP servers on every run", () => {
    expect(claudeArgs('do it')).toContain('--strict-mcp-config');
    expect(claudeArgs('do it', { noTools: true }).filter((a) => a === '--strict-mcp-config')).toHaveLength(1);
  });

  it("loads ronin's skills without the product repo's settings", () => {
    const args = claudeArgs('do it', { pluginDir: '/app/plugin' });
    expect(args.join(' ')).toContain('--plugin-dir /app/plugin --setting-sources user');
    expect(claudeArgs('do it')).not.toContain('--plugin-dir');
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

describe('streamSteps', () => {
  it('sums up a subagent by what it was asked, not its raw input', () => {
    const event = {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Task', input: { description: 'worker de tests', prompt: 'largo…' } }] },
    };
    expect(streamSteps(event)).toEqual([{ kind: 'tool', name: 'Task', summary: 'worker de tests' }]);
  });
});
