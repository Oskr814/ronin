import { describe, expect, it } from 'vitest';

import { demoGuard } from './demo-guard.js';

const goodEnv = (): NodeJS.ProcessEnv => ({
  RONIN_DEMO_TOKEN: 'sim-token',
  RONIN_GITHUB_TOKEN: 'sim-token',
  GH_TOKEN: 'sim-token',
  RONIN_GITHUB_API_URL: 'http://github-sim:3961',
  CLAUDE_COMMAND: '/app/bin/scripted-claude',
  RONIN_MAIL_DIR: '/data/mail',
});

describe('demoGuard', () => {
  it('no da motivos con un entorno de demo válido', () => {
    expect(demoGuard(goodEnv())).toEqual([]);
  });

  it.each([
    ['ANTHROPIC_API_KEY', { ANTHROPIC_API_KEY: 'sk-real' }],
    ['CLAUDE_CODE_OAUTH_TOKEN', { CLAUDE_CODE_OAUTH_TOKEN: 'oauth' }],
    ['OPENAI_API_KEY', { OPENAI_API_KEY: 'sk-real' }],
    ['CODEX_API_KEY', { CODEX_API_KEY: 'codex' }],
    ['GMAIL_APP_PASSWORD', { GMAIL_APP_PASSWORD: 'secret' }],
    ['RONIN_GITHUB_TOKEN', { RONIN_GITHUB_TOKEN: 'ghp_real' }],
    ['GH_TOKEN', { GH_TOKEN: 'ghp_real' }],
    ['RONIN_GITHUB_TOKEN', { RONIN_GITHUB_TOKEN: undefined }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: '' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://api.github.com' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://github.com/api' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'no es una url' }],
    ['CLAUDE_COMMAND', { CLAUDE_COMMAND: 'claude' }],
    ['CLAUDE_COMMAND', { CLAUDE_COMMAND: '' }],
    ['RONIN_MAIL_DIR', { RONIN_MAIL_DIR: '' }],
    ['RONIN_DEMO_TOKEN', { RONIN_DEMO_TOKEN: '' }],
  ])('da un motivo que nombra %s', (variable, change) => {
    const env = { ...goodEnv(), ...change };

    const reasons = demoGuard(env);

    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.every((r) => r.startsWith('La demo no arranca: '))).toBe(true);
    expect(reasons.some((r) => r.includes(variable))).toBe(true);
  });

  it('acepta un host parecido a github.com', () => {
    const env = { ...goodEnv(), RONIN_GITHUB_API_URL: 'http://github.com.example.test:3961' };

    expect(demoGuard(env)).toEqual([]);
  });
});
