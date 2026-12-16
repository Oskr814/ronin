import { afterEach, describe, expect, it, vi } from 'vitest';

const NAMES = ['RONIN_GITHUB_API_URL', 'RONIN_GITHUB_WEB_URL'];

async function loadConfig() {
  vi.resetModules();
  for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID']) {
    process.env[name] ??= 'x';
  }

  return (await import('./config.js')).config;
}

afterEach(() => {
  for (const name of NAMES) delete process.env[name];
});

describe('GitHub addresses', () => {
  it('uses GitHub when nothing is set', async () => {
    const config = await loadConfig();

    expect(config.githubApiUrl).toBe('https://api.github.com');
    expect(config.githubWebUrl).toBe('https://github.com');
  });

  it('takes the addresses from the environment, without the trailing slash', async () => {
    process.env.RONIN_GITHUB_API_URL = 'http://sim:3961/';
    process.env.RONIN_GITHUB_WEB_URL = 'http://sim:3961//';

    const config = await loadConfig();

    expect(config.githubApiUrl).toBe('http://sim:3961');
    expect(config.githubWebUrl).toBe('http://sim:3961');
  });

  it.each([
    ['RONIN_GITHUB_API_URL', 'github-sim:3971'],
    ['RONIN_GITHUB_API_URL', 'no es una url'],
    ['RONIN_GITHUB_WEB_URL', 'ftp://127.0.0.1:3971'],
  ])('does not start with %s set to %s', async (name, value) => {
    process.env[name] = value;

    const loading = loadConfig();

    await expect(loading).rejects.toThrow(new RegExp(`^${name} no es una dirección http o https válida`));
  });
});
