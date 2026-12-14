import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { CodexAgent } = await import('./agent.js');
const { codexModelsOf } = await import('./models.js');
const { codexCallsIn, codexRpcIn, installFakeCodex, scriptCodex } = await import('./simulator/fake-codex.js');

// The models of a Codex account (#1019): model/list of an app-server, in
// ronin's words, against a fake `codex` (simulator/fake-codex.ts) that runs
// in the account's CODEX_HOME.

// As codex-cli 0.175.0 answers, with names made up.
const efforts = (...names: string[]) => names.map((reasoningEffort) => ({ reasoningEffort, description: '' }));
const LUNA = {
  id: 'gpt-9-luna',
  model: 'gpt-9-luna',
  displayName: 'GPT-9-Luna',
  isDefault: true,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: efforts('low', 'medium', 'high'),
};
const SOL = {
  id: 'gpt-8-sol',
  model: 'gpt-8-sol',
  displayName: 'GPT-8-Sol',
  isDefault: false,
  defaultReasoningEffort: 'low',
  supportedReasoningEfforts: efforts('low'),
};
const HIDDEN = { ...SOL, id: 'gpt-x', model: 'gpt-x', hidden: true };

const command = installFakeCodex();
let accountHome: string;

beforeEach(() => {
  accountHome = mkdtempSync(join(tmpdir(), 'ronin-codex-models-'));
  writeFileSync(join(accountHome, 'auth.json'), JSON.stringify({ tokens: { refresh_token: 'inventado' }, last_refresh: '2026-12-01T00:00:00Z' }));
});

const agent = () =>
  new CodexAgent({ connectionId: 'c', account: 'equipo', codexHome: accountHome, command, baseEnv: { PATH: process.env.PATH, OPENAI_API_KEY: 'sk-x' } });

describe('codexModelsOf', () => {
  it('keeps the default, its efforts and the one it runs without being told, and leaves the hidden ones out', () => {
    const models = codexModelsOf([LUNA, SOL, HIDDEN]);

    expect(models).toEqual([
      { value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { value: 'gpt-8-sol', name: 'GPT-8-Sol', efforts: ['low'], defaultEffort: 'low' },
    ]);
  });
});

describe('CodexAgent.models', () => {
  it("asks an app-server with the account's login, every page, and no thread", async () => {
    scriptCodex(accountHome, { models: [[LUNA], [SOL]] });

    const models = await agent().models();

    expect(models.map((m) => m.value)).toEqual(['gpt-9-luna', 'gpt-8-sol']);
    const [call] = codexCallsIn(accountHome);
    expect(call!.argv).toEqual(['app-server']);
    expect(call!.home.auth).toBe(true);
    expect(call!.env.CODEX_HOME).not.toBe(accountHome);
    expect(call!.env.OPENAI_API_KEY).toBeNull();
    const methods = codexRpcIn(accountHome).map((m) => m.method);
    expect(methods).toEqual(['initialize', 'initialized', 'model/list', 'model/list']);
  });

  it('says unsupported when model/list fails', async () => {
    scriptCodex(accountHome, { modelsError: 'sin plan' });

    const asking = agent().models();

    await expect(asking).rejects.toMatchObject({ code: 'unsupported', message: /sin plan/ });
  });

  it('says unauthorized without a login', async () => {
    rmSync(join(accountHome, 'auth.json'));

    const asking = agent().models();

    await expect(asking).rejects.toMatchObject({ code: 'unauthorized' });
  });
});
