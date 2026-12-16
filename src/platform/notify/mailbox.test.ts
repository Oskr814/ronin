import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const config = vi.hoisted(() => ({
  gmailUser: '',
  gmailAppPassword: '',
  notifyTo: '',
  mailDir: null as string | null,
}));
vi.mock('../config/config.js', () => ({ config }));

const createTransport = vi.fn();
vi.mock('nodemailer', () => ({ default: { createTransport: (...args: unknown[]) => createTransport(...args) } }));

vi.mock('../state/local-state.js', () => ({ recordBlock: vi.fn().mockResolvedValue(undefined) }));

const { sendMail, notifyBlocker, mailEnabled } = await import('./notifier.js');

let dir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'ronin-mailbox-'));
  config.mailDir = join(dir, 'mail');
  config.gmailUser = '';
  config.notifyTo = 'persona@gmail.com';
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function mailFiles(): Promise<string[]> {
  return (await readdir(config.mailDir as string)).sort();
}

describe('mailbox', () => {
  it('writes the email to the mail dir and opens no SMTP', async () => {
    await sendMail({ to: 'persona@gmail.com', subject: 'Hola', text: 'cuerpo', html: '<p>cuerpo</p>' });

    const files = await mailFiles();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.json$/);
    const saved = JSON.parse(await readFile(join(config.mailDir as string, files[0]), 'utf8'));
    expect(saved).toEqual({ to: 'persona@gmail.com', subject: 'Hola', text: 'cuerpo', html: '<p>cuerpo</p>' });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('never collides on the same millisecond', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await Promise.all([1, 2, 3].map((n) => sendMail({ to: 'persona@gmail.com', subject: `m${n}`, text: 'x' })));
    } finally {
      vi.useRealTimers();
    }

    expect(await mailFiles()).toHaveLength(3);
  });

  it('is enabled by the mail dir alone, and notifyBlocker writes there', async () => {
    expect(mailEnabled()).toBe(true);

    await notifyBlocker({ issueUrl: 'https://x/issues/1', reason: 'algo' });

    const files = await mailFiles();
    expect(files).toHaveLength(1);
    const saved = JSON.parse(await readFile(join(config.mailDir as string, files[0]), 'utf8'));
    expect(saved.subject).toContain('algo');
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('is disabled without mail dir and without Gmail', () => {
    config.mailDir = null;

    expect(mailEnabled()).toBe(false);
  });
});
