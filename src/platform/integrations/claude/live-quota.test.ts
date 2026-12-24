import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the live agent learns of the account's quota goes into the registry,
// as a run's does: a spec's conversation that hits the limit leaves the
// account out, and the tick doesn't wake it again on every pass.

const recordRateLimit = vi.fn(async (..._args: unknown[]) => {});
const recordUsageLimitHit = vi.fn(async (..._args: unknown[]) => ({ resetAt: '2100-01-01T00:00:00.000Z' }));
vi.mock('@platform/claude/claude-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/claude/claude-usage.js')>()),
  recordRateLimit: (...args: unknown[]) => recordRateLimit(...args),
  recordUsageLimitHit: (...args: unknown[]) => recordUsageLimitHit(...args),
}));

let emit: (event: unknown) => void = () => {};
vi.mock('./claude-config.js', () => ({
  withClaudeConfig: async (_a: unknown, _d: unknown, _u: unknown, env: unknown, _l: unknown, fn: (env: unknown) => Promise<void>) => fn(env),
}));
vi.mock('./process.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./process.js')>()),
  spawnClaudeStream: async (opts: { onEvent: (event: unknown) => void; onExit: (why: string) => void }) => {
    emit = opts.onEvent;
    return { send: () => {}, stop: async () => opts.onExit('stopped') };
  },
}));

const { LiveClaude } = await import('./live.js');

const OPTS = {
  command: 'claude',
  cwd: '/work',
  user: null,
  account: 'bmedical',
  claudeConfigDir: '/claude/equipo',
  pluginDir: '/plugin',
  access: 'read' as const,
  label: 'spec DEV-1',
};
const LIMIT = "You've hit your session limit · resets 6:30pm (UTC)";
const synthetic = { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: LIMIT }] } };
const failed = { type: 'result', is_error: true, result: LIMIT };

async function started() {
  const agent = new LiveClaude(OPTS);
  await agent.start();

  return agent;
}

describe("the live agent and the account's quota", () => {
  beforeEach(() => {
    recordRateLimit.mockClear();
    recordUsageLimitHit.mockClear();
  });

  it('records the limit it hits before the turn ends, with the window it names', async () => {
    // Arrange
    const agent = await started();
    const turn = agent.ask('hola', () => {});

    // Act
    emit(synthetic);
    emit(failed);
    const result = await turn;

    // Assert
    expect(result.ok).toBe(false);
    expect(recordUsageLimitHit).toHaveBeenCalledTimes(1);
    expect(recordUsageLimitHit).toHaveBeenCalledWith('/claude/equipo', expect.objectContaining({ window: 'five_hour' }));
  });

  it('records each rate_limit_event, and a rejected one as the limit hit with its windows', async () => {
    // Arrange
    const agent = await started();
    const info = {
      status: 'rejected',
      rateLimitType: 'five_hour',
      resetsAt: 4102400000,
      unifiedWindows: { five_hour: { utilization: 1, resetsAt: 4102400000 } },
    };
    const turn = agent.ask('hola', () => {});

    // Act
    emit({ type: 'rate_limit_event', rate_limit_info: info });
    emit(failed);
    await turn;

    // Assert
    expect(recordRateLimit).toHaveBeenCalledWith('/claude/equipo', info);
    expect(recordUsageLimitHit).toHaveBeenCalledWith('/claude/equipo', expect.objectContaining({ window: 'five_hour', fiveHour: expect.anything() }));
  });

  it('records no limit for a turn that answered, nor for one that failed for something else', async () => {
    // Arrange
    const agent = await started();

    // Act
    const answered = agent.ask('hola', () => {});
    emit({ type: 'result', is_error: false, result: 'Listo: el endpoint ahora dice "usage limit".' });
    await answered;
    const broken = agent.ask('otra vez', () => {});
    emit({ type: 'result', is_error: true, result: 'API Error: 500' });
    await broken;

    // Assert
    expect(recordUsageLimitHit).not.toHaveBeenCalled();
  });
});
