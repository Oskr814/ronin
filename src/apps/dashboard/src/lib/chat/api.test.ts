// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { waiting, type ChatView } from './api.js';

// When the chat reads itself again on its own (#1184): while ronin answers,
// and while a person's message waits for it, in case the bus's notice is lost.

const view = (working: unknown, statuses: Array<[boolean, string]>) =>
  ({ session: { working }, messages: statuses.map(([fromAgent, status]) => ({ fromAgent, status })) }) as unknown as ChatView;

describe('the chat reading itself again', () => {
  it('does while ronin answers or a person’s message is queued, and not otherwise', () => {
    // Act
    const answering = waiting(view({ n: 2 }, [[false, 'taken']]));
    const queued = waiting(
      view(null, [
        [false, 'taken'],
        [true, 'done'],
        [false, 'queued'],
      ]),
    );
    const quiet = waiting(
      view(null, [
        [false, 'taken'],
        [true, 'done'],
      ]),
    );
    const unread = waiting(undefined);

    // Assert
    expect([answering, queued, quiet, unread]).toEqual([true, true, false, false]);
  });
});
