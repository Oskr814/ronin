import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { createUser, issueLink, redeemLink, setLogin, updateUser } from '@domains/access/accounts.js';
import { hashPassword } from '@domains/access/password.js';
import { forgetAccount } from '@domains/access/account-cache.js';
import { cookie, missingAuthConfig, readSession, sealSession, sessionLogin, SESSION_COOKIE, type AuthConfig, type AuthSession } from './auth.js';
import { memorySessionStore } from './sessions.js';
import { parseCookies } from '@platform/http/cookies.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
useTestDb([
  'portal_requests',
  'portal_users',
  'meetings',
  'deploys',
  'portal_updates',
  'dashboard_sessions',
  'quotas',
  'repo_state',
  'locks',
  'lock_waits',
  'runs',
  'settings_log',
]);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const CONFIG: AuthConfig = {
  url: 'https://media.example.ts.net:8443',
  sessionSecret: 'x'.repeat(40),
  admins: ['oskr814'],
  allowedUsers: ['oskr814'],
  sessionDays: 7,
};

const request = (cookie?: string) => ({ headers: cookie ? { cookie } : {} }) as IncomingMessage;

// An account of ronin that enters the dashboard as `login`, with its password set.
async function account(login: string, email = `${login}@example.com`) {
  const user = await createUser({ email, name: login, grants: [], createdBy: 'oskr814', login });
  const { token } = await issueLink(user.id, 'invite');
  return (await redeemLink(token, await hashPassword('una-contraseña-larga')))!;
}

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  forgetAccount();
});

describe('missingAuthConfig', () => {
  it('is empty when everything is set', () => {
    expect(missingAuthConfig(CONFIG)).toEqual([]);
  });

  it('names what is missing, and asks for a long session secret', () => {
    const missing = missingAuthConfig({ ...CONFIG, url: '', sessionSecret: 'short' });

    expect(missing).toEqual(['DASHBOARD_URL', 'DASHBOARD_SESSION_SECRET (32+ caracteres)']);
    // Without admins or a list of who gets in, it runs too.
    expect(missingAuthConfig({ ...CONFIG, admins: [], allowedUsers: [] })).toEqual([]);
  });

  it('with one person, asks only for the secret', () => {
    expect(missingAuthConfig({ ...CONFIG, url: '' }, { personal: true })).toEqual([]);
  });
});

describe('parseCookies', () => {
  it('reads every cookie of the header', () => {
    expect(parseCookies('a=1; ronin_session=x.y; b=%20z')).toEqual({ a: '1', ronin_session: 'x.y', b: ' z' });
    expect(parseCookies(undefined)).toEqual({});
  });
});

describe('sessions', () => {
  const now = Date.parse('2026-10-16T12:00:00Z');
  const DAY = 24 * 60 * 60 * 1000;
  // A session the server knows, and its cookie.
  async function open(login = 'oskr814', opts: { secret?: string; sid?: string; days?: number; account?: AuthSession['account'] } = {}) {
    const sessions = memorySessionStore();
    const sid = opts.sid ?? 'sid-1';
    await sessions.add(sid, { login: login.toLowerCase(), expiresAt: now + (opts.days ?? 7) * DAY });
    const value = sealSession({ login, sid, ...(opts.account ? { account: opts.account } : {}) }, opts.secret ?? CONFIG.sessionSecret, opts.days ?? 7, now);
    return { sessions, value, cookie: `${SESSION_COOKIE}=${value}` };
  }

  it('names the cookie with __Host-, so only this host, over HTTPS and on every path, can set it', () => {
    const header = cookie(SESSION_COOKIE, 'x', 60);

    expect(SESSION_COOKIE).toBe('__Host-ronin_session');
    expect(header).toContain('; Path=/;');
    expect(header).toContain('; Secure;');
    expect(header).toContain('; HttpOnly;');
    expect(header).not.toMatch(/Domain=/i);
  });

  it('lets in a current session of someone on the allowlist, without a token: ronin finds it apart', async () => {
    const { sessions, cookie } = await open('Oskr814');

    const session = await readSession(request(cookie), CONFIG, sessions, now + 60_000);

    expect(session).toEqual({ login: 'oskr814', sid: 'sid-1' });
    expect(await sessionLogin(request(cookie), CONFIG, sessions, now + 60_000)).toBe('oskr814');
  });

  it('lets in a password session while its account still enters as that login, with that password', async () => {
    const user = await account('oskr814');
    const { sessions, cookie } = await open('oskr814', { account: { id: user.id, version: user.sessionVersion } });

    const session = await readSession(request(cookie), CONFIG, sessions, now);

    expect(session).toEqual({ login: 'oskr814', sid: 'sid-1', account: { id: user.id, version: user.sessionVersion } });
  });

  it('turns away a password session once its password changes, its login goes, or it is disabled', async () => {
    const changed = await account('oskr814');
    const { sessions, cookie } = await open('oskr814', { account: { id: changed.id, version: changed.sessionVersion } });
    const { token } = await issueLink(changed.id, 'reset');
    await redeemLink(token, await hashPassword('otra-contraseña-larga'));
    forgetAccount();

    const afterPassword = await readSession(request(cookie), CONFIG, sessions, now);

    expect(afterPassword).toBeNull();

    const taken = await account('valeria');
    const { sessions: hers, cookie: herCookie } = await open('valeria', { account: { id: taken.id, version: taken.sessionVersion } });
    const open2 = { ...CONFIG, allowedUsers: ['valeria'] };
    expect(await readSession(request(herCookie), open2, hers, now)).not.toBeNull();
    await setLogin(taken.id, null);
    forgetAccount();
    expect(await readSession(request(herCookie), open2, hers, now)).toBeNull();

    const off = await account('beto');
    const { sessions: his, cookie: hisCookie } = await open('beto', { account: { id: off.id, version: off.sessionVersion } });
    await updateUser(off.id, { disabled: true });
    forgetAccount();
    expect(await readSession(request(hisCookie), open2, his, now)).toBeNull();
  });

  it('turns away a session the server no longer has, though the cookie still decrypts', async () => {
    const { sessions, cookie } = await open();

    await sessions.remove('sid-1');

    expect(await readSession(request(cookie), CONFIG, sessions, now)).toBeNull();
  });

  it('turns away a session id the server never gave, or of someone else', async () => {
    const { sessions } = await open('otra');
    const forged = sealSession({ login: 'oskr814', sid: 'otro' }, CONFIG.sessionSecret, 7, now);
    const borrowed = sealSession({ login: 'oskr814', sid: 'sid-1' }, CONFIG.sessionSecret, 7, now);

    expect(await readSession(request(`${SESSION_COOKIE}=${forged}`), CONFIG, sessions, now)).toBeNull();
    expect(await readSession(request(`${SESSION_COOKIE}=${borrowed}`), CONFIG, sessions, now)).toBeNull();
  });

  it('turns away an expired session, by the cookie or by the server', async () => {
    const { sessions, cookie } = await open();
    const { sessions: shorter, cookie: same } = await open('oskr814', { days: 1 });
    await shorter.add('sid-1', { login: 'oskr814', expiresAt: now + 1_000 });

    expect(await readSession(request(cookie), CONFIG, sessions, now + 8 * DAY)).toBeNull();
    expect(await readSession(request(same), CONFIG, shorter, now + 2_000)).toBeNull();
  });

  it('turns away a session sealed with another secret, or changed by hand', async () => {
    const { sessions, value } = await open();
    const { value: other } = await open('oskr814', { secret: 'y'.repeat(40) });
    const [version, iv, sealed, tag] = value.split('.');
    const flipped = Buffer.from(sealed, 'base64url');
    flipped[0] ^= 1;

    expect(await readSession(request(`${SESSION_COOKIE}=${other}`), CONFIG, sessions, now)).toBeNull();
    expect(await readSession(request(`${SESSION_COOKIE}=${[version, iv, flipped.toString('base64url'), tag].join('.')}`), CONFIG, sessions, now)).toBeNull();
  });

  it('reads a cookie of the GitHub login (v3) as no session', async () => {
    const { sessions, value } = await open();
    const v3 = value.replace(/^v4\./, 'v3.');

    expect(await readSession(request(`${SESSION_COOKIE}=${v3}`), CONFIG, sessions, now)).toBeNull();
  });

  it('turns away someone taken off the allowlist, even with a valid session', async () => {
    const { sessions, cookie } = await open();

    expect(await readSession(request(cookie), { ...CONFIG, admins: [], allowedUsers: ['otra'] }, sessions, now)).toBeNull();
  });

  it('lets in an admin whatever the team says, and nobody else outside it, even when it is empty (#834)', async () => {
    const { sessions, cookie } = await open();

    const asAdmin = await readSession(request(cookie), { ...CONFIG, allowedUsers: ['otra'] }, sessions, now);
    const outside = await readSession(request(cookie), { ...CONFIG, admins: ['otra'], allowedUsers: [] }, sessions, now);

    expect(asAdmin?.login).toBe('oskr814');
    expect(outside).toBeNull();
  });

  it('is null without a cookie or with garbage', async () => {
    const { sessions } = await open();

    expect(await sessionLogin(request(), CONFIG, sessions, now)).toBeNull();
    expect(await sessionLogin(request(`${SESSION_COOKIE}=nada`), CONFIG, sessions, now)).toBeNull();
  });
});
