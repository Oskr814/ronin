import { describe, expect, it } from 'vitest';
import { codexModel } from './process.js';
import { codexConfigToml } from './home.js';

// Codex through a gateway (#1302): its URL in the run's config.toml, the
// key in an environment variable, and any model the gateway lists.
describe('Codex through a gateway', () => {
  it('talks to the gateway with the key from the environment', () => {
    // Act
    const toml = codexConfigToml({ sandbox: 'read-only', gateway: 'https://gateway.example.com' });

    // Assert
    expect(toml).toContain('model_provider = "ronin_gateway"');
    expect(toml).toContain(
      [
        '[model_providers.ronin_gateway]',
        'name = "Gateway"',
        'base_url = "https://gateway.example.com/v1"',
        'env_key = "RONIN_GATEWAY_KEY"',
        'wire_api = "responses"',
      ].join('\n'),
    );
    expect(codexConfigToml({ sandbox: 'read-only' })).not.toContain('model_provider');
  });

  it("runs Anthropic's models through it, which an account drops", () => {
    // Act
    const through = codexModel('claude-sonnet-4-5', {}, true);
    const account = codexModel('claude-sonnet-4-5', {});

    // Assert
    expect([through, account]).toEqual(['claude-sonnet-4-5', undefined]);
  });
});
