import { describe, expect, it } from 'vitest';
import { proposeLevels } from './propose-levels.js';

// The model of each level, by its name (#1438).
describe('proposeLevels', () => {
  it.each([
    [
      'claude',
      ['claude-haiku-5-5', 'claude-sonnet-4-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'openai/gpt-5'],
      { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-6', advanced: 'claude-opus-5-6' },
    ],
    [
      'codex',
      ['openai/gpt-5-mini', 'openai/gpt-5', 'openai/gpt-5-codex', 'claude-sonnet-5-6'],
      { fast: 'openai/gpt-5-mini', balanced: 'openai/gpt-5', advanced: 'openai/gpt-5-codex' },
    ],
    ['claude', ['claude-opus-5-6', 'modelo-interno'], { advanced: 'claude-opus-5-6' }],
    ['claude', ['modelo-interno', 'gpt-5'], {}],
  ])('of %s, by the names of %j', (integration, models, levels) => {
    expect(proposeLevels(integration, models)).toEqual(levels);
  });
});
