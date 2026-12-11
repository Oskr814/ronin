import { describe, expect, it, vi } from 'vitest';

// A conversation's agent in the middle of an answer (#931): its text as it
// comes, a message told to it between two steps, and the turn claude opens
// on its own for one it didn't read.

let emit: (event: unknown) => void = () => {};
const sent: unknown[] = [];
vi.mock('./process.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./process.js')>()),
  withClaudeConfig: async (_a: unknown, _d: unknown, _u: unknown, env: unknown, _l: unknown, fn: (env: unknown) => Promise<void>) => fn(env),
  spawnClaudeStream: async (opts: { onEvent: (event: unknown) => void; onExit: (why: string) => void }) => {
    emit = opts.onEvent;
    return { send: (m: unknown) => sent.push(m), stop: async () => opts.onExit('stopped') };
  },
}));

const { LiveClaude, liveArgs } = await import('./live.js');

const OPTS = {
  command: 'claude',
  cwd: '/work',
  user: null,
  account: 'equipo',
  claudeConfigDir: '/claude/equipo',
  pluginDir: '/plugin',
  access: 'edit' as const,
  label: 'spec P-1',
  partialText: true,
};

const delta = (text: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const messageStart = { type: 'stream_event', event: { type: 'message_start' } };
const read = (path: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: `/work/${path}` } }] } });
const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', content: '…' }] } };
const result = (text: string) => ({ type: 'result', is_error: false, result: text });

async function started() {
  const agent = new LiveClaude(OPTS);
  await agent.start();
  sent.length = 0;

  return agent;
}

describe('a live agent in the middle of an answer (#931)', () => {
  it('asks claude for its text as it comes, only when told to', () => {
    // Arrange
    const base = { pluginDir: '/plugin', access: 'edit' as const };

    // Act
    const partial = liveArgs({ ...base, partialText: true });
    const whole = liveArgs(base);

    // Assert
    expect(partial).toContain('--include-partial-messages');
    expect(whole).not.toContain('--include-partial-messages');
  });

  it('says the text of the turn as it comes, each message after the one before, and what it said before its reply', async () => {
    // Arrange
    const agent = await started();
    const texts: string[] = [];

    // Act
    const answer = agent.ask('hola', () => {}, undefined, { onText: (t) => texts.push(t) });
    emit(messageStart);
    emit(delta('Sigo con '));
    emit(delta('b.txt.'));
    emit(read('b.txt'));
    emit(messageStart);
    emit(delta('Listo'));
    emit(result('Listo'));
    const r = await answer;

    // Assert
    expect(texts).toEqual(['Sigo con', 'Sigo con b.txt.', 'Sigo con b.txt.\n\nListo']);
    expect(r.said).toBe('Sigo con b.txt.');
    expect(r.unheard).toBeUndefined();
  });

  it("hands a message told mid-answer to claude, and says it's read with the next tool's result", async () => {
    // Arrange
    const agent = await started();
    let heard = 0;
    const answer = agent.ask('lee los tres', () => {}, undefined, { onHeard: () => heard++ });
    emit(read('a.txt'));

    // Act
    const told = agent.tell('y uno más');
    const before = heard;
    emit(toolResult);
    emit(result('Los leí, con lo que agregaste.'));
    const r = await answer;

    // Assert
    expect(told).toBe(true);
    expect(sent).toHaveLength(2);
    expect(before).toBe(0);
    expect(heard).toBe(1);
    expect(r.unheard).toBeUndefined();
  });

  it('refuses a message with no answer under way', async () => {
    // Arrange
    const agent = await started();

    // Act
    const told = agent.tell('hola');

    // Assert
    expect(told).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('follows the turn claude opens for a message the answer ended without reading, with what it did before', async () => {
    // Arrange
    const agent = await started();
    const answer = agent.ask('lee c.txt', () => {});
    emit(read('c.txt'));
    emit(toolResult);
    agent.tell('¿y d.txt?');
    emit(result('c.txt tiene 50 líneas.'));
    const first = await answer;
    emit(read('d.txt'));
    const steps: string[] = [];

    // Act
    const following = agent.follow(
      (s) => steps.push(s),
      () => {},
    );
    emit(read('e.txt'));
    emit(result('d.txt tiene 50 líneas.'));
    const second = await following;

    // Assert
    expect(first).toMatchObject({ ok: true, reply: 'c.txt tiene 50 líneas.', unheard: 1 });
    expect(steps).toEqual(['Leyó d.txt', 'Leyó e.txt']);
    expect(second).toMatchObject({ ok: true, reply: 'd.txt tiene 50 líneas.' });
    expect(agent.busy).toBe(false);
  });

  it('gives the turn that followed at once when it already ended', async () => {
    // Arrange
    const agent = await started();
    const answer = agent.ask('lee c.txt', () => {});
    agent.tell('¿y d.txt?');
    emit(result('c.txt tiene 50 líneas.'));
    await answer;
    emit(result('d.txt tiene 50 líneas.'));

    // Act
    const second = await agent.follow(() => {});

    // Assert
    expect(second.reply).toBe('d.txt tiene 50 líneas.');
  });
});
