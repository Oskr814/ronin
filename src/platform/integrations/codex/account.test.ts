import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexPlanName, newAccountHome, readCodexAccount, readCodexAuth } from './account.js';
import { CodexLoginMissingError } from './home.js';
import { codexRpcIn, installFakeCodex, scriptCodex } from './simulator/fake-codex.js';

const command = installFakeCodex();
let cwd: string;
let home: string;

// An id_token as codex keeps it, unsigned: only its claims are read.
const jwt = (claims: object) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.firma`;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'ronin-codex-account-'));
  home = mkdtempSync(join(tmpdir(), 'ronin-codex-account-home-'));
});

describe("a Codex account's folder (#1019)", () => {
  it('goes next to the default one, or in the data directory without CODEX_HOME', () => {
    // Arrange
    const docker = { CODEX_HOME: '/codex/default' };
    const local = { RONIN_DATA_DIR: '/datos' };

    // Act
    const inDocker = newAccountHome('equipo', docker);
    const inData = newAccountHome('equipo', local);

    // Assert
    expect(inDocker).toBe('/codex/equipo');
    expect(newAccountHome('default', docker)).toBe('/codex/default');
    expect(inData).toBe('/datos/codex/equipo');
  });

  it('says who the login is and its plan, from its id_token', async () => {
    // Arrange
    const idToken = jwt({ email: 'persona@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } });
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ tokens: { id_token: idToken } }));

    // Act
    const info = await readCodexAuth(home);
    const none = await readCodexAuth(join(home, 'no-existe'));

    // Assert
    expect(info).toEqual({ email: 'persona@example.com', plan: 'plus' });
    expect(none).toBeNull();
    expect(codexPlanName('plus')).toBe('ChatGPT Plus');
    expect(codexPlanName('prolite')).toBe('ChatGPT prolite');
    expect(codexPlanName('unknown')).toBeNull();
  });
});

describe('readCodexAccount', () => {
  it('asks the app-server for the account, its windows and its models (#1019), without a turn', async () => {
    // Arrange
    writeFileSync(join(home, 'auth.json'), '{}');
    scriptCodex(cwd, {
      account: { type: 'chatgpt', email: 'persona@example.com', planType: 'pro', workspaceName: null },
      rateLimits: {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 4102444800 },
          secondary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: 4103049600 },
          planType: 'pro',
        },
        rateLimitsByLimitId: null,
      },
      models: [[{ id: 'gpt-9-luna', model: 'gpt-9-luna', displayName: 'GPT-9-Luna', isDefault: true, supportedReasoningEfforts: [] }]],
    });

    // Act
    const read = await readCodexAccount({ command, account: 'equipo', codexHome: home, cwd });

    // Assert
    expect(read.info).toEqual({ email: 'persona@example.com', plan: 'pro' });
    expect(read.limits?.windows).toEqual([
      { utilization: 0.42, minutes: 300, resetsAt: new Date(4102444800 * 1000).toISOString() },
      { utilization: 0.17, minutes: 10080, resetsAt: new Date(4103049600 * 1000).toISOString() },
    ]);
    const methods = codexRpcIn(cwd).map((m) => m.method);
    expect(methods).toEqual(['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'model/list']);
    expect(read.models).toEqual({ models: [{ value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: [] }] });
  });

  it('fails when codex says the account has no session', async () => {
    // Arrange
    writeFileSync(join(home, 'auth.json'), '{}');
    scriptCodex(cwd, {});

    // Act
    const failed = await readCodexAccount({ command, account: 'equipo', codexHome: home, cwd }).catch((error: Error) => error.message);

    // Assert
    expect(failed).toBe('codex dice que la cuenta no tiene sesión');
  });

  it("doesn't start codex without the account's login", async () => {
    // Arrange
    scriptCodex(cwd, {});

    // Act
    const failed = await readCodexAccount({ command, account: 'equipo', codexHome: home, cwd }).catch((error: unknown) => error);

    // Assert
    expect(failed).toBeInstanceOf(CodexLoginMissingError);
    expect(codexRpcIn(cwd)).toEqual([]);
  });
});
