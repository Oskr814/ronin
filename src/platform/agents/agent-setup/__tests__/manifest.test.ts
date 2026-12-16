import { describe, it, expect } from 'vitest';
import { agentSetupOf, parseAgentBlock, renderTools } from '../manifest.js';

describe('parseAgentBlock', () => {
  it('reads the steps, what reruns them, the path and the env', () => {
    const raw = {
      setup: {
        steps: [
          { run: 'mise install', name: 'lenguaje' },
          { run: 'bundle install', cwd: 'api', timeoutSeconds: 900 },
        ],
        rerunOn: ['.tool-versions', 'Gemfile.lock'],
        path: ['{{tools}}/mise/shims'],
        env: { MISE_DATA_DIR: '{{ tools }}/mise' },
      },
    };

    const block = parseAgentBlock(raw);

    expect(block?.setup).toEqual({
      steps: [
        { run: 'mise install', name: 'lenguaje' },
        { run: 'bundle install', cwd: 'api', timeoutSeconds: 900 },
      ],
      rerunOn: ['.tool-versions', 'Gemfile.lock'],
      path: ['{{tools}}/mise/shims'],
      env: { MISE_DATA_DIR: '{{ tools }}/mise' },
    });
  });

  it('has nothing to say without the block, and an empty one without setup', () => {
    expect(parseAgentBlock(undefined)).toBeUndefined();
    expect(parseAgentBlock({})).toEqual({});
  });

  it.each([
    [{ setup: { steps: [] } }, 'steps debe ser una lista no vacía'],
    [{ setup: { steps: [{ start: 'x' }] } }, 'debe ser un paso { "run": "…" }'],
    [{ setup: { steps: [{ run: 'x' }], env: { PATH: '/x' } } }, 'no puede definir PATH (va en `path`)'],
    [{ setup: { steps: [{ run: 'x' }], env: { HOME: '/x' } } }, 'no puede definir HOME'],
    [{ setup: { steps: [{ run: 'x' }], path: ['{{dir}}/bin'] } }, 'variable de plantilla desconocida: {{dir}}'],
    [{ setup: { steps: [{ run: 'x', timeoutSeconds: 0 }] } }, 'timeoutSeconds debe ser un número positivo'],
    [{ setup: { steps: [{ run: 'x' }], rerunOn: [] } }, 'rerunOn debe ser una lista no vacía'],
  ])('rejects %j', (raw, message) => {
    expect(() => parseAgentBlock(raw)).toThrow(message);
  });
});

describe('agentSetupOf', () => {
  it("takes the setup from a manifest's text, and nothing from one without it or that doesn't parse", () => {
    const text = JSON.stringify({ apps: {}, agent: { setup: { steps: [{ run: 'make' }] } } });

    expect(agentSetupOf(text)).toEqual({ steps: [{ run: 'make' }] });
    expect(agentSetupOf('{"apps": {}}')).toBeNull();
    expect(agentSetupOf('{')).toBeNull();
    expect(agentSetupOf(null)).toBeNull();
  });
});

describe('renderTools', () => {
  it('puts the cache where {{tools}} is', () => {
    expect(renderTools('{{tools}}/bin:{{ tools }}/shims', '/repos/x/ronin-tools/arm64/abc')).toBe(
      '/repos/x/ronin-tools/arm64/abc/bin:/repos/x/ronin-tools/arm64/abc/shims',
    );
  });
});
