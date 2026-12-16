import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { demoGuard } from './demo-guard.js';

const goodEnv = (): NodeJS.ProcessEnv => ({
  CODEX_HOME: mkdtempSync(join(tmpdir(), 'codex-empty-')),
  DATABASE_URL: 'postgres://ronin:ronin-demo@postgres:5432/ronin',
  RONIN_DEMO_TOKEN: 'sim-token',
  RONIN_GITHUB_TOKEN: 'sim-token',
  GH_TOKEN: 'sim-token',
  RONIN_GITHUB_API_URL: 'http://github-sim:3971',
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
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://API.GITHUB.COM' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://api.github.com.' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://uploads.github.com' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://evil.github.com' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://raw.githubusercontent.com' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'https://githubusercontent.com' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: 'http://github-sim@api.github.com' }],
    ['RONIN_GITHUB_APP_ID', { RONIN_GITHUB_APP_ID: '12345' }],
    ['RONIN_GITHUB_APP_KEY_PATH', { RONIN_GITHUB_APP_KEY_PATH: '/keys/app.pem' }],
    ['LINEAR_API_KEY_NORTHWIND', { LINEAR_API_KEY_NORTHWIND: 'lin_api_x' }],
    ['JIRA_TOY_API_TOKEN', { JIRA_TOY_API_TOKEN: 'tok' }],
    ['RONIN_MAIL_DIR', { RONIN_MAIL_DIR: '   ' }],
    ['RONIN_GITHUB_API_URL', { RONIN_GITHUB_API_URL: '  ' }],
    ['CLAUDE_COMMAND', { CLAUDE_COMMAND: '  ' }],
    ['RONIN_DEMO_TOKEN', { RONIN_DEMO_TOKEN: '  ', RONIN_GITHUB_TOKEN: '  ', GH_TOKEN: '  ' }],
    ['GITHUB_TOKEN', { GITHUB_TOKEN: 'ghp_real' }],
    ['GH_ENTERPRISE_TOKEN', { GH_ENTERPRISE_TOKEN: 'ghp_real' }],
    ['GH_HOST', { GH_HOST: 'github.example.com' }],
    ['DATABASE_URL', { DATABASE_URL: undefined }],
    ['DATABASE_URL', { DATABASE_URL: '' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://ronin:secret@db.example.com:5432/ronin' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://ronin:secret@localhost:5432/ronin' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres:///ronin?host=/var/run/postgresql' }],
    ['DATABASE_URL', { DATABASE_URL: 'no es una url' }],
  ])('da un motivo que nombra %s', (variable, change) => {
    const env = { ...goodEnv(), ...change };

    const reasons = demoGuard(env);

    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.every((r) => r.startsWith('La demo no arranca: '))).toBe(true);
    expect(reasons.some((r) => r.includes(variable))).toBe(true);
  });

  it('acepta un host parecido a github.com', () => {
    const env = { ...goodEnv(), RONIN_GITHUB_API_URL: 'http://github.com.example.test:3971' };

    expect(demoGuard(env)).toEqual([]);
  });

  it('no cuenta como credencial una variable en blanco', () => {
    const env = { ...goodEnv(), ANTHROPIC_API_KEY: ' \t', OPENAI_API_KEY: '' };

    expect(demoGuard(env)).toEqual([]);
  });

  it('acepta la base de la demo, con mayúsculas o un punto final', () => {
    const env = { ...goodEnv(), DATABASE_URL: 'postgresql://ronin:ronin-demo@POSTGRES.:5432/ronin' };

    expect(demoGuard(env)).toEqual([]);
  });

  it('acepta RONIN_CONNECTIONS_KEY, que la demo trae fija', () => {
    const env = { ...goodEnv(), RONIN_CONNECTIONS_KEY: 'demo-key' };

    expect(demoGuard(env)).toEqual([]);
  });

  it('rechaza un CODEX_HOME con auth.json y acepta uno sin él', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-'));
    const env = { ...goodEnv(), CODEX_HOME: home };
    const before = demoGuard(env);
    writeFileSync(join(home, 'auth.json'), '{}');

    const after = demoGuard(env);

    expect(before).toEqual([]);
    expect(after.some((r) => r.includes('CODEX_HOME'))).toBe(true);
  });
});

describe('demo-guard como script', () => {
  it('corre y sale con 1 aunque se lo llame por un enlace simbólico', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-'));
    mkdirSync(join(dir, 'bin'));
    const link = join(dir, 'bin', 'guard.ts');
    symlinkSync(join(import.meta.dirname, 'demo-guard.ts'), link);

    const run = () =>
      execFileSync(join(import.meta.dirname, '..', '..', '..', 'node_modules', '.bin', 'tsx'), [link], {
        env: { PATH: process.env.PATH ?? '', HOME: dir },
        stdio: 'pipe',
      });

    expect(run).toThrow(/La demo no arranca/);
  }, 30_000);
});
