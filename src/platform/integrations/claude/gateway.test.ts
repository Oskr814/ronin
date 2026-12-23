import { describe, expect, it } from 'vitest';
import { GATEWAY_LIMIT_PATTERN, GatewayError, gatewayBaseUrl, gatewayBudget, gatewayModels } from './gateway.js';
import { gatewayEnv } from './claude-config.js';

// A gateway in front of the models (#1302), asked by HTTP. Invented data:
// a gateway at gateway.example.com with a key «sk-prueba».
const GATEWAY = { baseUrl: 'https://gateway.example.com', key: 'sk-prueba' };

// A fetch that answers each path with a status and a body.
function fakeFetch(answers: Record<string, { status?: number; body?: unknown }>) {
  const asked: Array<{ url: string; auth: string | null }> = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    asked.push({ url, auth: new Headers(init?.headers).get('authorization') });
    const answer = answers[new URL(url).pathname];
    if (!answer) return new Response('no', { status: 404 });

    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
  }) as typeof fetch;

  return { fetcher, asked };
}

describe('a gateway', () => {
  it('takes its URL with or without the trailing slash or /v1, and only http(s)', () => {
    // Act
    const read = ['https://gateway.example.com/', 'https://gateway.example.com/v1', ' http://10.0.0.1:4000 ', 'ftp://x', 'gateway', 7].map(gatewayBaseUrl);

    // Assert
    expect(read).toEqual(['https://gateway.example.com', 'https://gateway.example.com', 'http://10.0.0.1:4000', null, null, null]);
  });

  it('lists its models with who serves each one, from /model/info when it says', async () => {
    // Arrange
    const { fetcher, asked } = fakeFetch({
      '/v1/models': { body: { data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }, { id: 'equipo-rapido' }, { id: 'gpt-5' }] } },
      '/model/info': {
        body: {
          data: [
            { model_name: 'equipo-rapido', litellm_params: { model: 'gemini/gemini-2.5-flash' } },
            { model_name: 'gpt-5', model_info: { litellm_provider: 'openai' } },
          ],
        },
      },
    });

    // Act
    const models = await gatewayModels(GATEWAY, fetcher);

    // Assert
    expect(models.map((m) => [m.value, m.name, m.provider, m.efforts.length > 0])).toEqual([
      ['claude-sonnet-4-5', 'Claude Sonnet 4.5', 'anthropic', true],
      ['equipo-rapido', 'equipo-rapido', 'gemini', false],
      ['gpt-5', 'gpt-5', 'openai', false],
    ]);
    expect(asked[0]).toEqual({ url: 'https://gateway.example.com/v1/models', auth: 'Bearer sk-prueba' });
  });

  it('names the provider from the model when the gateway has no /model/info', async () => {
    // Arrange
    const { fetcher } = fakeFetch({
      '/v1/models': { body: { data: [{ id: 'anthropic/claude-haiku-4-5' }, { id: 'mistral/mistral-large' }, { id: 'raro' }] } },
    });

    // Act
    const models = await gatewayModels(GATEWAY, fetcher);

    // Assert
    expect(models.map((m) => m.provider)).toEqual(['anthropic', 'mistral', 'other']);
  });

  it('says the key is refused on a 401, and that it does not answer when the call fails', async () => {
    // Arrange
    const refused = fakeFetch({ '/v1/models': { status: 401 } }).fetcher;
    const down = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof fetch;

    // Act
    const [a, b] = await Promise.all([gatewayModels(GATEWAY, refused).catch((e) => e), gatewayModels(GATEWAY, down).catch((e) => e)]);

    // Assert
    expect(a).toBeInstanceOf(GatewayError);
    expect([a.reason, b.reason]).toEqual(['unauthorized', 'unreachable']);
  });

  it("reads what the key spent and may spend, and nothing when the gateway doesn't say", async () => {
    // Arrange
    const litellm = fakeFetch({ '/key/info': { body: { info: { spend: 18.4, max_budget: 50 } } } }).fetcher;
    const other = fakeFetch({}).fetcher;
    const unlimited = fakeFetch({ '/key/info': { body: { info: { spend: 3, max_budget: null } } } }).fetcher;

    // Act
    const budgets = await Promise.all([gatewayBudget(GATEWAY, litellm), gatewayBudget(GATEWAY, other), gatewayBudget(GATEWAY, unlimited)]);

    // Assert
    expect(budgets).toEqual([{ spent: 18.4, max: 50 }, null, null]);
  });

  it('tells a run the gateway turned down for its limit from one that just failed', () => {
    // Act
    const read = [
      'API Error: 429 {"error":{"message":"rate limit"}}',
      'API Error: 400 Budget has been exceeded! Current cost: 50.1, Max budget: 50',
      'API Error: 500 internal',
      'el test falló',
    ].map((m) => GATEWAY_LIMIT_PATTERN.test(m));

    // Assert
    expect(read).toEqual([true, true, false, false]);
  });

  it("runs claude against it with its key and its levels as Claude's aliases, never an account's login", () => {
    // Arrange
    const env = { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-viejo', ANTHROPIC_API_KEY: 'sk-ant-api' };

    // Act
    const out = gatewayEnv(env, { ...GATEWAY, aliases: { opus: 'claude-opus-4-5', sonnet: 'claude-sonnet-4-5' } }, '/tmp/run');

    // Assert
    expect(out).toEqual({
      PATH: '/bin',
      CLAUDE_CONFIG_DIR: '/tmp/run',
      ANTHROPIC_BASE_URL: 'https://gateway.example.com',
      ANTHROPIC_AUTH_TOKEN: 'sk-prueba',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-5',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-5',
    });
  });
});
