import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The configuration of a personal installation (#503): only the dev's token.
// What personal.ts derives is already in the data directory, so loading it
// doesn't ask GitHub.
const dataDir = mkdtempSync(join(tmpdir(), 'ronin-config-personal-'));
const token = 'ghp_del_dev';
const hash = createHash('sha256').update(token).digest('hex').slice(0, 16);
writeFileSync(join(dataDir, 'personal.json'), JSON.stringify({ login: 'ana', token: hash, sessionSecret: 'a'.repeat(64) }));

for (const name of ['RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID', 'WEBHOOK_SECRET', 'DASHBOARD_SESSION_SECRET']) {
  delete process.env[name];
}
process.env.RONIN_MODE = 'personal';
process.env.RONIN_GITHUB_TOKEN = token;
process.env.RONIN_DATA_DIR = dataDir;

const { config } = await import('./config.js');

describe('the configuration in personal mode', () => {
  it("works as the dev: the login is the token's, and so is the runner", () => {
    const who = { mode: config.mode, login: config.githubLogin, runner: config.runnerId };

    expect(who).toEqual({ mode: 'personal', login: 'ana', runner: 'ana' });
  });

  it('starts without email, webhooks or a session secret of its own', () => {
    const server = { gmail: config.gmailUser, notifyTo: config.notifyTo, webhookSecret: config.webhookSecret };

    expect(server).toEqual({ gmail: '', notifyTo: '', webhookSecret: '' });
    expect(config.dashboard.sessionSecret).toBe('a'.repeat(64));
  });
});
