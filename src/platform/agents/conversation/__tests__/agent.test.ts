import { describe, expect, it } from 'vitest';
import type { LiveClaudeOptions, TurnResult } from '@platform/agents/live-claude.js';
import { TurnAgent, type TurnAgentOptions, type TurnProcess } from '../agent.js';

const OPTS: TurnAgentOptions = {
  command: 'claude',
  cwd: '/tmp/spec',
  user: null,
  account: 'tienda',
  claudeConfigDir: '',
  pluginDir: '/plugin',
  label: 'spec',
  configDir: '/tmp/spec-home/claude',
};
const answered = (reply: string): TurnResult => ({ ok: true, reply, costUsd: 0.1, durationMs: 5, interrupted: false });

// A process per turn, as the fake sees them: what it was started with, and whether it ended.
function fakes(sessions: string[], opts: { failStart?: boolean } = {}) {
  const made: Array<{ opts: LiveClaudeOptions; stopped: boolean }> = [];
  const make = (o: LiveClaudeOptions): TurnProcess => {
    const entry = { opts: o, stopped: false };
    made.push(entry);
    const session = sessions[made.length - 1] ?? null;

    return {
      sessionId: session,
      start: async () => {
        if (opts.failStart) throw new Error('no arrancó');
      },
      ask: async (text) => answered(`a ${text}`),
      stop: async () => {
        entry.stopped = true;
      },
    };
  };

  return { made, make };
}

describe('the agent of a conversation', () => {
  it('starts a process for each turn that resumes the session the last one left, and ends it', async () => {
    const { made, make } = fakes(['s-1', 's-2']);
    const agent = new TurnAgent(OPTS, null, make);

    const first = await agent.ask('hola', () => {});
    const second = await agent.ask('sigue', () => {});

    expect([first.reply, second.reply]).toEqual(['a hola', 'a sigue']);
    expect(made.map((m) => m.opts.resume)).toEqual([undefined, 's-1']);
    expect(made.map((m) => m.stopped)).toEqual([true, true]);
    expect(made[0]!.opts.configDir).toBe('/tmp/spec-home/claude');
    expect(agent.sessionId).toBe('s-2');
    expect(agent.busy).toBe(false);
  });

  it('resumes the session an earlier job left', async () => {
    const { made, make } = fakes(['s-8']);
    const agent = new TurnAgent(OPTS, 's-7', make);

    await agent.ask('hola', () => {});

    expect(made[0]!.opts.resume).toBe('s-7');
    expect(agent.sessionId).toBe('s-8');
  });

  it('throws when its process does not start, and keeps the session for the next turn', async () => {
    const { made, make } = fakes([], { failStart: true });
    const agent = new TurnAgent(OPTS, 's-7', make);

    await expect(agent.ask('hola', () => {})).rejects.toThrow('no arrancó');

    expect(made[0]!.stopped).toBe(true);
    expect(agent.sessionId).toBe('s-7');
    expect(agent.busy).toBe(false);
  });
});
