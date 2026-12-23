import { describe, expect, it } from 'vitest';
import { keepsSession } from '../switch.js';

// Another agent connection in the middle of a conversation (#1302): whether
// it goes on with the session, or gets what was said.
describe('moving a conversation to another agent connection', () => {
  it('goes on with the session only from Claude to Claude, at a model of Anthropic', () => {
    // Act
    const read = [
      keepsSession('claude', { kind: 'claude' }),
      keepsSession('claude:12', { kind: 'claude', provider: 'anthropic' }),
      keepsSession('claude', { kind: 'claude', provider: 'openai' }),
      keepsSession('claude:12', { kind: 'codex' }),
      keepsSession('codex', { kind: 'codex' }),
      keepsSession(null, { kind: 'claude' }),
    ];

    // Assert
    expect(read).toEqual([true, true, false, false, false, false]);
  });
});
