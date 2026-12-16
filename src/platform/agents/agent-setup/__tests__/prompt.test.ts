import { describe, it, expect } from 'vitest';
import { toolsLine } from '../prompt.js';
import type { AgentTools } from '../setup.js';

const tools = (status: AgentTools['status'], error?: string): AgentTools => ({
  status,
  dir: '/repos/northwind/shoppingcart/ronin-tools/arm64/abc',
  env: {},
  path: [],
  steps: ['lenguaje', 'gemas'],
  ...(error ? { error } : {}),
});

describe('toolsLine', () => {
  it('tells a run its environment is ready, so it doesn’t build it again', () => {
    const line = toolsLine(tools('ready'));

    expect(line).toContain('(lenguaje, gemas)');
    expect(line).toContain("Don't install languages");
  });

  it('tells it the setup failed and why, so it doesn’t try on its own', () => {
    const line = toolsLine(tools('failed', 'gcc: not found'));

    expect(line).toContain('gcc: not found');
    expect(line).toContain("Don't build that environment yourself");
  });

  it('says nothing for a repo without a setup', () => {
    expect(toolsLine(null)).toBe('');
  });
});
