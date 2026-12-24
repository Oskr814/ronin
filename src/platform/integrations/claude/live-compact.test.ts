import { describe, expect, it, vi } from 'vitest';

// Compacting a conversation's session (#1079): `/compact` goes to the claude
// that's up as one more message, and its result ends it. Not tried yet with
// the CLI itself: this is what the Agent SDK documents for its slash commands.

let emit: (event: unknown) => void = () => {};
const sent: unknown[] = [];
vi.mock('./claude-config.js', () => ({
  withClaudeConfig: async (_a: unknown, _d: unknown, _u: unknown, env: unknown, _l: unknown, fn: (env: unknown) => Promise<void>) => fn(env),
}));
vi.mock('./process.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./process.js')>()),
  spawnClaudeStream: async (opts: { onEvent: (event: unknown) => void; onExit: (why: string) => void }) => {
    emit = opts.onEvent;
    return { send: (message: unknown) => sent.push(message), stop: async () => opts.onExit('stopped') };
  },
}));

const { LiveClaude } = await import('./live.js');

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

async function compacting() {
  sent.length = 0;
  const agent = new LiveClaude(OPTS);
  await agent.start();

  // In an object: awaited, the compaction itself would be waited for.
  return { agent, done: agent.compact() };
}

describe("compacting a conversation's session", () => {
  it('sends /compact as a text of its own and ends with its result', async () => {
    // Arrange
    const { done } = await compacting();

    // Act
    emit({ type: 'system', subtype: 'compact_boundary', session_id: 's-1', compact_metadata: { trigger: 'manual', pre_tokens: 150_000 } });
    emit({ type: 'result', is_error: false, result: '', session_id: 's-1' });
    const r = await done;

    // Assert
    expect(sent).toEqual([{ type: 'user', message: { role: 'user', content: '/compact' } }]);
    expect(r.ok).toBe(true);
    expect(r.context).toBeUndefined();
  });

  it('is refused while a turn is under way', async () => {
    // Arrange
    const { agent, done } = await compacting();

    // Act
    const again = await agent.compact();
    emit({ type: 'result', is_error: false, result: '' });
    await done;

    // Assert
    expect(again).toMatchObject({ ok: false, reply: 'el agente todavía está con el pedido anterior' });
    expect(sent).toHaveLength(1);
  });
});
