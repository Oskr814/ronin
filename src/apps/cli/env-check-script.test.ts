import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// What scripts/deploy.sh looks at in .env before replacing what runs (#1390,
// scripts/env-check.sh), against a docker that only echoes: its `compose
// config` answers what .env has, as Compose writes it.
const ROOT = join(import.meta.dirname, '..', '..', '..');
const VERSION = 'v2026.12.26-1';

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$OUT"
case "$*" in
  *"config ronin"*)
    [ -z "$NO_CONFIG" ] || exit 1
    printf 'name: ronin\\nservices:\\n  postgres:\\n    environment:\\n      WEBHOOK_SECRET: de-otro\\n  ronin:\\n    command:\\n      - api\\n    environment:\\n'
    sed -nE 's/^([A-Z_]+)=$/      \\1: ""/p; s/^([A-Z_]+)=(.+)/      \\1: \\2/p' .env
    printf '    image: ronin\\nvolumes:\\n  ronin-files:\\n    name: x\\n' ;;
  *"select credential_kind"*) echo "$CODE" ;;
esac
`;

const FULL = {
  RONIN_VERSION: VERSION,
  DATABASE_URL: 'postgres://ronin:clave@postgres:5432/ronin',
  RONIN_CONNECTIONS_KEY: 'llave-secreta',
  RUNNER_ID: 'persona',
  GMAIL_USER: 'persona@gmail.com',
  GMAIL_APP_PASSWORD: 'x',
  NOTIFY_TO: 'persona@gmail.com',
  WEBHOOK_SECRET: 'x',
  DASHBOARD_URL: 'https://ronin.example.com',
  DASHBOARD_SESSION_SECRET: 'x',
  BACKUP_AGE_RECIPIENTS: 'age1x',
};

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-env-check-'));
  for (const dir of ['scripts', 'bin']) mkdirSync(join(root, dir));
  for (const script of ['image.sh', 'env-check.sh', 'deploy.sh']) copyFileSync(join(ROOT, 'scripts', script), join(root, 'scripts', script));
  writeFileSync(join(root, 'VERSION'), `${VERSION}\n`);
  for (const [name, text] of Object.entries({ docker: FAKE_DOCKER, curl: '#!/bin/sh\nexit 1\n', gh: '#!/bin/sh\nexit 1\n' })) {
    writeFileSync(join(root, 'bin', name), text);
    chmodSync(join(root, 'bin', name), 0o755);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function deploy(values: Record<string, string>, extra: Record<string, string> = {}) {
  const log = join(root, 'calls');
  writeFileSync(log, '');
  const lines = Object.entries({ ...FULL, ...values }).map(([key, value]) => `${key}=${value}\n`);
  writeFileSync(join(root, '.env'), lines.join(''));
  const env = { HOME: root, PATH: `${join(root, 'bin')}:${process.env.PATH}`, OUT: log, ...extra };
  const done = spawnSync('bash', [join(root, 'scripts', 'deploy.sh')], { cwd: root, env, encoding: 'utf8' });

  return { code: done.status, out: done.stdout, err: done.stderr, deployed: readFileSync(log, 'utf8').includes('up -d --no-deps') };
}

describe('scripts/deploy.sh, before replacing what runs', () => {
  it('deploys with nothing to say when .env has what it takes', () => {
    const done = deploy({});

    expect(done).toMatchObject({ code: 0, err: '', deployed: true });
    expect(done.out).not.toContain('aviso');
  });

  it.each(['RONIN_CONNECTIONS_KEY', 'RUNNER_ID', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'WEBHOOK_SECRET'])('does not deploy without %s', (key) => {
    const done = deploy({ [key]: '' });

    expect(done).toMatchObject({ code: 1, deployed: false });
    expect(done.err).toContain(`\n  ${key}: `);
  });

  it('says everything that is missing at once, and no value', () => {
    const done = deploy({ DATABASE_URL: 'postgres://ronin:@postgres:5432/ronin', RUNNER_ID: '', NOTIFY_TO: '' });

    for (const key of ['RONIN_PG_PASSWORD', 'RUNNER_ID', 'NOTIFY_TO']) expect(done.err).toContain(`\n  ${key}: `);
    expect(done.out + done.err).not.toContain('llave-secreta');
  });

  it.each([
    ['a GitHub App, whose webhooks bring their secret', { WEBHOOK_SECRET: '' }, { CODE: 'app' }],
    ['the emails kept in files', { GMAIL_USER: '', GMAIL_APP_PASSWORD: '', NOTIFY_TO: '', RONIN_MAIL_DIR: '/tmp/mail' }, {}],
    ['one person', { RONIN_MODE: 'personal', RUNNER_ID: '', GMAIL_USER: '', GMAIL_APP_PASSWORD: '', NOTIFY_TO: '', WEBHOOK_SECRET: '' }, {}],
  ])('asks for less with %s', (_, values, extra) => {
    expect(deploy(values, extra as Record<string, string>)).toMatchObject({ code: 0, deployed: true });
  });

  it('only warns of what it can run without, and of what is left over', () => {
    const done = deploy({ BACKUP_AGE_RECIPIENTS: '', DASHBOARD_URL: '', DASHBOARD_GITHUB_CLIENT_ID: 'x', ANTHROPIC_API_KEY_CONTOSO: 'x', AGENT_MODEL: 'opus' });

    expect(done).toMatchObject({ code: 0, deployed: true });
    expect(done.out).toContain('falta BACKUP_AGE_RECIPIENTS');
    expect(done.out).toContain('falta DASHBOARD_URL');
    expect(done.out).toContain('ya no se usa: ANTHROPIC_API_KEY_CONTOSO, DASHBOARD_GITHUB_CLIENT_ID');
    expect(done.out).toContain('se elige en Ajustes: AGENT_MODEL');
  });

  it('does not deploy when the configuration cannot be read', () => {
    expect(deploy({}, { NO_CONFIG: '1' })).toMatchObject({ code: 1, deployed: false });
  });

  it('does not ask when going back to the version there was', () => {
    expect(deploy({ RONIN_CONNECTIONS_KEY: '' }, { RONIN_SKIP_ENV_CHECK: '1' })).toMatchObject({ code: 0, deployed: true });
  });
});

describe('scripts/env-check.sh', () => {
  it('goes in the image with the scripts that use it', () => {
    expect(readFileSync(join(ROOT, 'Dockerfile'), 'utf8')).toContain('scripts/env-check.sh');
  });

  it('calls left over only what the example no longer has', () => {
    const script = readFileSync(join(ROOT, 'scripts', 'env-check.sh'), 'utf8');
    const names = [...script.matchAll(/^(?:UNREAD|MOVED)_ENV='(.+)'$/gm)].flatMap((m) => m[1].split('|'));
    const example = readFileSync(join(ROOT, '.env.example'), 'utf8');

    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => new RegExp(`^(# )?${name}=`, 'm').test(example))).toEqual([]);
  });
});
