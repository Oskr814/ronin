import { describe, expect, it, vi } from 'vitest';
import { serveTurns, type Served } from '../serve.js';

vi.mock('@platform/events/bus.js', () => ({ eventHub: () => null }));

// A conversation whose turns answer as `outcomes` says, one by one.
function served(outcomes: string[], over: Partial<Served> = {}) {
  const cuts: string[] = [];
  let turns = 0;
  const s: Served = {
    turn: async () => outcomes[turns++] ?? 'nothing',
    closed: async () => false,
    busy: () => false,
    cut: async (why) => {
      cuts.push(why);
    },
    hears: () => true,
    ...over,
  };

  return { s, cuts, turns: () => turns };
}

describe('the turns of a conversation', () => {
  it('answers while something is queued, and ends when nothing is left', async () => {
    const { s, turns } = served(['answered', 'answered', 'nothing']);

    const end = await serveTurns(s);

    expect(end).toBe('done');
    expect(turns()).toBe(3);
  });

  it('ends without quota, for the messages to wait', async () => {
    const { s, turns } = served(['answered', 'quota', 'answered']);

    const end = await serveTurns(s);

    expect(end).toBe('quota');
    expect(turns()).toBe(2);
  });

  it('ends at once when it was closed', async () => {
    const { s, turns } = served(['answered'], { closed: async () => true });

    const end = await serveTurns(s);

    expect(end).toBe('closed');
    expect(turns()).toBe(0);
  });

  it('cuts the turn under way when it is closed from outside', async () => {
    let closed = false;
    let busy = false;
    let finish!: () => void;
    const { s, cuts } = served([], {
      turn: async () => {
        busy = true;
        await new Promise<void>((done) => (finish = done));
        busy = false;
        return 'answered';
      },
      busy: () => busy,
      closed: async () => closed,
      cut: async (why) => {
        cuts.push(why);
        finish();
      },
    });

    const serving = serveTurns(s, { pollMs: 5 });
    await vi.waitFor(() => expect(busy).toBe(true));
    closed = true;
    const end = await serving;

    expect(end).toBe('closed');
    expect(cuts).toEqual(['stopped']);
  });
});

describe('the turns of a conversation that waits for the next message (#931)', () => {
  it('takes a message that comes while it waits, and ends after a while without one', async () => {
    // Arrange
    const { s, turns } = served(['answered', 'nothing', 'nothing', 'answered']);
    const started = Date.now();

    // Act
    const end = await serveTurns(s, { pollMs: 5, lingerMs: 30 });

    // Assert
    expect(end).toBe('done');
    expect(turns()).toBeGreaterThanOrEqual(5);
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
  });

  it('ends without quota while it waits, for the messages to wait', async () => {
    // Arrange
    const { s } = served(['answered', 'nothing', 'quota']);

    // Act
    const end = await serveTurns(s, { pollMs: 5, lingerMs: 1000 });

    // Assert
    expect(end).toBe('quota');
  });
});
