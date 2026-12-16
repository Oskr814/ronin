import { afterEach, describe, expect, it, vi } from 'vitest';

// A team server still asks for Gmail (GMAIL_USER, GMAIL_APP_PASSWORD,
// NOTIFY_TO); RONIN_MAIL_DIR, the demo's mailbox (#1018), is what lets it
// start without them.

const MAIL = ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO'];
const saved = Object.fromEntries([...MAIL, 'RONIN_PRESET', 'RONIN_MODE', 'RONIN_MAIL_DIR'].map((name) => [name, process.env[name]]));

async function loadTeamConfig(mailDir?: string) {
  vi.resetModules();
  for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'RUNNER_ID']) process.env[name] ??= 'x';
  for (const name of [...MAIL, 'RONIN_MODE', 'RONIN_MAIL_DIR']) delete process.env[name];
  process.env.RONIN_PRESET = 'team';
  if (mailDir) process.env.RONIN_MAIL_DIR = mailDir;

  return (await import('./config.js')).config;
}

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('the email of a team server', () => {
  it('does not start without Gmail and without a mail dir', async () => {
    const loading = loadTeamConfig();

    await expect(loading).rejects.toThrow(/GMAIL_USER/);
  });

  it('starts with a mail dir instead of Gmail', async () => {
    const config = await loadTeamConfig('/data/mail');

    expect(config.mailDir).toBe('/data/mail');
    expect(config.gmailUser).toBe('');
  });
});
