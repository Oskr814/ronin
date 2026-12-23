import { beforeEach, describe, expect, it, vi } from 'vitest';

const tokens = vi.hoisted(() => ({ byAccount: {} as Record<string, string>, gateways: {} as Record<string, { baseUrl: string; key: string }> }));
vi.mock('@platform/claude/claude-tokens.js', () => ({
  claudeAccountToken: async (account: string) => tokens.byAccount[account] ?? null,
  claudeGatewayOf: async (account: string) => tokens.gateways?.[account] ?? null,
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { claudeModelsOf, MODELS_ARGS } = await import('./models.js');
const { ClaudeAgent } = await import('./agent.js');
const { installFakeClaude, scriptModels, streamCalls } = await import('./simulator/fake-claude.js');

// The models of a Claude account (#1019): what `initialize` answers, in
// ronin's words, against a fake `claude` (simulator/fake-claude.ts).

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// As Claude Code 2.1.346 answers, with names made up.
const INITIALIZE = [
  { value: 'default', resolvedModel: 'claude-opus-9', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'opus', resolvedModel: 'claude-opus-9', displayName: 'Opus 9', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-9', displayName: 'Sonnet 9', supportsEffort: true, supportedEffortLevels: EFFORTS },
  {
    value: 'claude-opus-8',
    resolvedModel: 'claude-opus-8',
    displayName: 'Opus 8',
    overflow: true,
    supportsEffort: true,
    supportedEffortLevels: ['low', 'high'],
  },
  { value: 'claude-haiku-7', resolvedModel: 'claude-haiku-7', displayName: 'Haiku 7', overflow: true, supportsThinkingOff: true },
];

const command = installFakeClaude();
const agent = () =>
  new ClaudeAgent({ connectionId: 'c', account: 'northwind', claudeConfigDir: '/x/.claude-northwind', command, baseEnv: { PATH: process.env.PATH } });

beforeEach(() => {
  tokens.byAccount = {};
  scriptModels(command, { models: INITIALIZE });
});

describe('claudeModelsOf', () => {
  it('takes the alias the default resolves to as the default, leaves `default` out, and marks the older ones', () => {
    const models = claudeModelsOf(INITIALIZE);

    expect(models).toEqual([
      { value: 'opus', name: 'Opus 9', default: true, efforts: EFFORTS },
      { value: 'sonnet', name: 'Sonnet 9', efforts: EFFORTS },
      { value: 'claude-opus-8', name: 'Opus 8', older: true, efforts: ['low', 'high'] },
      { value: 'claude-haiku-7', name: 'Haiku 7', older: true, efforts: [] },
    ]);
  });

  it("is empty for what isn't a list", () => {
    expect(claudeModelsOf(undefined)).toEqual([]);
    expect(claudeModelsOf({ models: [] })).toEqual([]);
  });
});

describe('ClaudeAgent.models', () => {
  it("asks claude with the account's token, in a config of its own, and goes once it answers", async () => {
    tokens.byAccount.northwind = 'sk-ant-oat-de-prueba';

    const models = await agent().models();

    expect(models.map((m) => m.value)).toEqual(['opus', 'sonnet', 'claude-opus-8', 'claude-haiku-7']);
    const [call] = streamCalls(command).slice(-1);
    expect(call!.argv).toEqual(MODELS_ARGS);
    expect(call!.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-de-prueba');
    expect(call!.env.CLAUDE_CONFIG_DIR).not.toBe('/x/.claude-northwind');
  });

  it('without a token, with the login in its config directory', async () => {
    await agent().models();

    const [call] = streamCalls(command).slice(-1);
    expect(call!.env.CLAUDE_CONFIG_DIR).toBe('/x/.claude-northwind');
    expect(call!.env.CLAUDE_CODE_OAUTH_TOKEN).toBeNull();
  });

  it('says unsupported when claude refuses', async () => {
    scriptModels(command, { error: 'no se pudo' });

    const asking = agent().models();

    await expect(asking).rejects.toMatchObject({ code: 'unsupported', message: /no se pudo/ });
  });

  it('says unsupported when claude goes without answering', async () => {
    scriptModels(command, null);

    const asking = agent().models();

    await expect(asking).rejects.toMatchObject({ code: 'unsupported', message: /claude terminó/ });
  });
});
