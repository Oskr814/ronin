import { afterEach, describe, expect, it, vi } from 'vitest';

async function load(web?: string) {
  vi.resetModules();
  for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID']) {
    process.env[name] ??= 'x';
  }
  if (web) process.env.RONIN_GITHUB_WEB_URL = web;
  else delete process.env.RONIN_GITHUB_WEB_URL;

  return import('./web.js');
}

afterEach(() => {
  delete process.env.RONIN_GITHUB_WEB_URL;
});

describe('githubWeb', () => {
  it('points at github.com when nothing is set', async () => {
    const { githubWeb } = await load();

    expect(githubWeb('northwind/shoppingcart/pull/7')).toBe('https://github.com/northwind/shoppingcart/pull/7');
    expect(githubWeb('/northwind/shoppingcart')).toBe('https://github.com/northwind/shoppingcart');
  });

  it('points at the configured address', async () => {
    const { githubWeb } = await load('http://127.0.0.1:3961');

    expect(githubWeb('northwind/shoppingcart/pull/7')).toBe('http://127.0.0.1:3961/northwind/shoppingcart/pull/7');
  });
});

describe('isGithubWebUrl', () => {
  it('accepts GitHub and the configured address, and nothing else', async () => {
    const { isGithubWebUrl } = await load('http://127.0.0.1:3961');

    expect(isGithubWebUrl('https://github.com/northwind/shoppingcart')).toBe(true);
    expect(isGithubWebUrl('http://127.0.0.1:3961/northwind/shoppingcart/pull/7')).toBe(true);
    expect(isGithubWebUrl('https://example.com/x')).toBe(false);
    expect(isGithubWebUrl('http://127.0.0.1:39610/x')).toBe(false);
  });
});
