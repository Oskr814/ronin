import { describe, expect, it, vi } from 'vitest';

// How full a conversation's context is after each turn (#1079): what its
// last message read and wrote, and the most its model takes, which only the
// turn's result says.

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

const { LiveClaude, windowOf } = await import('./live.js');

const OPTS = {
  command: 'claude',
  cwd: '/work',
  user: null,
  account: 'equipo',
  claudeConfigDir: '/claude/equipo',
  pluginDir: '/plugin',
  access: 'read' as const,
  label: 'chat 1',
};

const OPUS = 'claude-opus-4-1';
const HAIKU = 'claude-haiku-4-5';
const usage = (input: number, cached: number, output: number) => ({
  input_tokens: input,
  cache_read_input_tokens: cached,
  cache_creation_input_tokens: 0,
  output_tokens: output,
});
const said = (model: string, u: ReturnType<typeof usage>, more: object = {}) => ({
  type: 'assistant',
  ...more,
  message: { model, usage: u, content: [{ type: 'text', text: '…' }] },
});
const result = (modelUsage?: object) => ({
  type: 'result',
  is_error: false,
  result: 'Listo',
  usage: usage(900_000, 0, 9_000),
  ...(modelUsage ? { modelUsage } : {}),
});

async function asked() {
  const agent = new LiveClaude(OPTS);
  await agent.start();

  // In an object: awaited, the answer itself would be waited for.
  return { answer: agent.ask('hola', () => {}) };
}

describe("a conversation's context after a turn", () => {
  it("says the last message's context and its model's window, not what the turn added up", async () => {
    // Arrange
    const { answer } = await asked();

    // Act
    emit(said(OPUS, usage(10, 20_000, 300)));
    emit(said(HAIKU, usage(5, 500_000, 5), { parent_tool_use_id: 'tool-1' }));
    emit(said(OPUS, usage(12, 40_000, 400)));
    emit(result({ [HAIKU]: { contextWindow: 100_000 }, [OPUS]: { contextWindow: 200_000 } }));
    const r = await answer;

    // Assert
    expect(r.context).toEqual({ used: 40_412, window: 200_000 });
  });

  it('says the context without a window when the result does not give one, and nothing when no message said it', async () => {
    // Arrange
    const first = (await asked()).answer;
    emit(said(OPUS, usage(12, 40_000, 400)));
    emit(result());
    const second = (await asked()).answer;

    // Act
    emit(result({ [OPUS]: { contextWindow: 200_000 } }));
    const [measured, unmeasured] = [await first, await second];

    // Assert
    expect(measured.context).toEqual({ used: 40_412, window: null });
    expect(unmeasured.context).toBeUndefined();
  });

  it("takes the largest window when its model's isn't there", () => {
    // Arrange
    const modelUsage = { [HAIKU]: { contextWindow: 100_000 }, 'claude-opus-4-1[1m]': { contextWindow: 1_000_000 } };

    // Act
    const window = windowOf(modelUsage, OPUS);

    // Assert
    expect(window).toBe(1_000_000);
    expect(windowOf({ [OPUS]: {} }, OPUS)).toBeNull();
    expect(windowOf(undefined, OPUS)).toBeNull();
  });
});
