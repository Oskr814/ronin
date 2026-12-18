import { describe, expect, it } from 'vitest';
import type { LiveAgentOptions, TurnResult } from '@platform/integrations/contract/agent.js';
import { TurnAgent, type TurnAgentOptions, type TurnProcess } from '../agent.js';

const OPTS: TurnAgentOptions = {
  cwd: '/tmp/spec',
  user: null,
  access: 'edit',
  pluginDir: '/plugin',
  label: 'spec',
  configDir: '/tmp/spec-home/claude',
};
const answered = (reply: string): TurnResult => ({ ok: true, reply, costUsd: 0.1, durationMs: 5, interrupted: false });

// A process per turn, as the fake sees them: what it was started with, and whether it ended.
function fakes(sessions: string[], opts: { failStart?: boolean } = {}) {
  const made: Array<{ opts: LiveAgentOptions; stopped: boolean }> = [];
  const make = (o: LiveAgentOptions): TurnProcess => {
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

describe('the agent of a conversation that stays up (#931)', () => {
  // A process that takes a message during its turn, and the turn it opens for one it didn't read.
  function live() {
    const made: Array<{ opts: LiveAgentOptions; stopped: boolean; told: string[] }> = [];
    let release: (r: TurnResult) => void = () => {};
    const make = (o: LiveAgentOptions): TurnProcess => {
      const entry = { opts: o, stopped: false, told: [] as string[] };
      made.push(entry);

      return {
        sessionId: `s-${made.length}`,
        start: async () => {},
        ask: (text) => (text === 'espera' ? new Promise((resolve) => (release = resolve)) : Promise.resolve(answered(`a ${text}`))),
        tell: (text) => (entry.told.push(text), true),
        follow: async () => answered('lo que faltaba'),
        stop: async () => {
          entry.stopped = true;
        },
      };
    };

    return { made, make, release: (r: TurnResult) => release(r) };
  }

  it('answers the next turn in the same process, and ends it after a while without turns', async () => {
    // Arrange
    const { made, make } = live();
    const agent = new TurnAgent(OPTS, null, make, { idleMs: 20 });

    // Act
    await agent.ask('hola', () => {});
    const started = agent.starting;
    await agent.ask('sigue', () => {});
    await new Promise((r) => setTimeout(r, 40));

    // Assert
    expect(started).toBe(false);
    expect(made).toHaveLength(1);
    expect(made[0]!.stopped).toBe(true);
    expect(agent.starting).toBe(true);
  });

  it('tells the turn under way a message, and refuses one with no turn going on', async () => {
    // Arrange
    const { made, make, release } = live();
    const agent = new TurnAgent(OPTS, null, make, { idleMs: 1000 });
    const before = agent.tell('antes');

    // Act
    const answer = agent.ask('espera', () => {});
    await new Promise((r) => setTimeout(r, 0));
    const during = agent.tell('y esto');
    release({ ...answered('listo'), unheard: 1 });
    const result = await answer;
    const followed = await agent.follow(() => {});
    await agent.stop();

    // Assert
    expect(before).toBe(false);
    expect(during).toBe(true);
    expect(made[0]!.told).toEqual(['y esto']);
    expect(result.unheard).toBe(1);
    expect(followed.reply).toBe('lo que faltaba');
  });

  // A process that takes a while to start, and whether it was asked anything.
  function slow() {
    let up: () => void = () => {};
    const state = { asked: 0, stopped: false };
    const make = (): TurnProcess => ({
      sessionId: 's-1',
      start: () => new Promise((resolve) => (up = resolve)),
      ask: async (text) => (state.asked++, answered(`a ${text}`)),
      interrupt: () => {},
      stop: async () => void (state.stopped = true),
    });

    return { state, make, up: () => up() };
  }

  it('asks nothing of a process stopped while it was starting, which stays up for the next turn (#1079)', async () => {
    // Arrange
    const { state, make, up } = slow();
    const agent = new TurnAgent(OPTS, null, make, { idleMs: 1000 });

    // Act
    const answer = agent.ask('hola', () => {});
    agent.interrupt();
    up();
    const result = await answer;
    const asked = state.asked;
    const next = await agent.ask('sigue', () => {});
    await agent.stop();

    // Assert
    expect(result).toMatchObject({ ok: false, interrupted: true });
    expect(asked).toBe(0);
    expect(next.reply).toBe('a sigue');
  });

  it('ends a process that was starting when it is told to go, without asking it anything (#1079)', async () => {
    // Arrange
    const { state, make, up } = slow();
    const agent = new TurnAgent(OPTS, null, make, { idleMs: 1000 });

    // Act
    const answer = agent.ask('hola', () => {});
    await agent.stop();
    up();
    const result = await answer;

    // Assert
    expect(result).toMatchObject({ ok: false, interrupted: false });
    expect(state).toEqual({ asked: 0, stopped: true });
    expect(agent.busy).toBe(false);
  });

  it('ends the process of a turn someone stopped with a message it did not read, so nothing answers it later', async () => {
    // Arrange
    const { made, make, release } = live();
    const agent = new TurnAgent(OPTS, null, make, { idleMs: 1000 });

    // Act
    const answer = agent.ask('espera', () => {});
    await new Promise((r) => setTimeout(r, 0));
    agent.tell('y esto');
    release({ ...answered(''), ok: false, interrupted: true, unheard: 1 });
    await answer;

    // Assert
    expect(made[0]!.stopped).toBe(true);
    expect(agent.starting).toBe(true);
  });
});
