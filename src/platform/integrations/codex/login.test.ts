import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancelCodexLogin, codexLogin, forgetCodexLogins, parseDeviceAuth, startCodexLogin } from './login.js';
import { codexCallsIn, installFakeCodex, scriptCodex } from './simulator/fake-codex.js';

const command = installFakeCodex();

// What codex-cli 0.175.0 prints, with its colors (the code is invented).
const PRINTED = [
  'Welcome to Codex [v\x1b[90m0.175.0\x1b[0m]',
  '',
  'Follow these steps to sign in with ChatGPT using device code authorization:',
  '',
  '1. Open this link in your browser and sign in to your account',
  '   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m',
  '',
  '2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m',
  '   \x1b[94mK7QF-2M9XA\x1b[0m',
];

const home = () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'ronin-codex-login-')), 'equipo');
  mkdirSync(dir);
  return dir;
};

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
};

afterEach(() => forgetCodexLogins());

describe('parseDeviceAuth', () => {
  it('reads the link, the code and how long it lasts from what codex prints', () => {
    // Arrange
    const output = PRINTED.join('\n');

    // Act
    const auth = parseDeviceAuth(output);

    // Assert
    expect(auth).toEqual({ url: 'https://auth.openai.com/codex/device', code: 'K7QF-2M9XA', expiresInMs: 15 * 60_000 });
  });

  it('waits while the code is still missing', () => {
    // Arrange
    const output = PRINTED.slice(0, 6).join('\n');

    // Act
    const auth = parseDeviceAuth(output);

    // Assert
    expect(auth).toBeNull();
  });
});

describe("a Codex account's login (#1019)", () => {
  it('gives the link and the code, and once codex ends with the login, the account is done', async () => {
    // Arrange
    const dir = home();
    scriptCodex(dir, { login: { stdout: PRINTED, waitMs: 150, auth: { tokens: {} } } });
    let done = 0;

    // Act
    const shown = await startCodexLogin({ command, account: 'equipo', home: dir, onDone: async () => void done++ });
    await until(() => codexLogin('equipo')?.step === 'done');

    // Assert
    expect(shown).toMatchObject({ account: 'equipo', step: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'K7QF-2M9XA' });
    expect(Date.parse(shown.expiresAt!) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(codexLogin('equipo')?.step).toBe('done');
    expect(done).toBe(1);
    expect(existsSync(join(dir, 'auth.json'))).toBe(true);
    expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toContain('cli_auth_credentials_store = "file"');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const call = codexCallsIn(dir)[0]!;
    expect(call.argv).toEqual(['login', '--device-auth']);
    expect(call.env).toMatchObject({ CODEX_HOME: dir, OPENAI_API_KEY: null, RONIN_SECRET: null });
  });

  it('runs one login at a time per account', async () => {
    // Arrange
    const dir = home();
    scriptCodex(dir, { login: { stdout: PRINTED, waitMs: 5_000 } });
    const opts = { command, account: 'equipo', home: dir, onDone: async () => {} };

    // Act
    const first = await startCodexLogin(opts);
    const second = await startCodexLogin(opts);

    // Assert
    expect(second).toBe(first);
    expect(codexCallsIn(dir)).toHaveLength(1);
  });

  it('stops codex when cancelled, without connecting anything', async () => {
    // Arrange
    const dir = home();
    scriptCodex(dir, { login: { stdout: PRINTED, waitMs: 5_000 } });
    let done = 0;
    await startCodexLogin({ command, account: 'equipo', home: dir, onDone: async () => void done++ });

    // Act
    const cancelled = cancelCodexLogin('equipo');
    await new Promise((r) => setTimeout(r, 300));

    // Assert
    expect(cancelled?.step).toBe('cancelled');
    expect(codexLogin('equipo')?.step).toBe('cancelled');
    expect(done).toBe(0);
    expect(existsSync(join(dir, 'auth.json'))).toBe(false);
  });

  it('says why when codex ends without the login', async () => {
    // Arrange
    const dir = home();
    scriptCodex(dir, { login: { stdout: [...PRINTED, 'Error: device code expired'], waitMs: 50, exitCode: 1 } });

    // Act
    await startCodexLogin({ command, account: 'equipo', home: dir, onDone: async () => {} });
    await until(() => codexLogin('equipo')?.step !== 'waiting');

    // Assert
    expect(codexLogin('equipo')).toMatchObject({ step: 'failed', error: expect.stringContaining('device code expired') });
  });

  it('refuses when codex ends before giving the code', async () => {
    // Arrange
    const dir = home();
    scriptCodex(dir, { login: { stdout: ['Error: no network'], exitCode: 1 } });

    // Act
    const refused = await startCodexLogin({ command, account: 'equipo', home: dir, onDone: async () => {} }).catch((error: Error) => error.message);

    // Assert
    expect(refused).toContain('no network');
    expect(codexLogin('equipo')?.step).toBe('failed');
  });
});
