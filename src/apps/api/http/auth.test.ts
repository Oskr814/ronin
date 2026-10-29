import { describe, it, expect } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { createHmac } from 'node:crypto';
import { cookie, missingAuthConfig, readSession, sealSession, sessionLogin, SESSION_COOKIE, type AuthConfig } from './auth.js';
import { memorySessionStore } from './sessions.js';
import { parseCookies } from '@platform/http/cookies.js';

const CONFIG: AuthConfig = {
  url: 'https://media.example.ts.net:8443',
  githubClientId: 'id',
  githubClientSecret: 'secret',
  sessionSecret: 'x'.repeat(40),
  admins: ['oskr814'],
  allowedUsers: ['oskr814'],
  sessionDays: 7,
};

const request = (cookie?: string) => ({ headers: cookie ? { cookie } : {} }) as IncomingMessage;

describe('missingAuthConfig', () => {
  it('is empty when everything is set', () => {
    expect(missingAuthConfig(CONFIG)).toEqual([]);
  });

  it('names what is missing, and asks for a long session secret', () => {
    expect(missingAuthConfig({ ...CONFIG, githubClientId: '', sessionSecret: 'short' })).toEqual([
      'DASHBOARD_GITHUB_CLIENT_ID', 'DASHBOARD_SESSION_SECRET (32+ caracteres)',
    ]);
    // Without admins it runs too: everyone sees what GitHub lets them.
    expect(missingAuthConfig({ ...CONFIG, admins: [] })).toEqual([]);
    // Without a list of who gets in, GitHub decides (#106).
    expect(missingAuthConfig({ ...CONFIG, allowedUsers: [] })).toEqual([]);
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
  async function open(login = 'oskr814', opts: { secret?: string; sid?: string; days?: number } = {}) {
    const sessions = memorySessionStore();
    const sid = opts.sid ?? 'sid-1';
    await sessions.add(sid, { login: login.toLowerCase(), expiresAt: now + (opts.days ?? 7) * DAY });
    const value = sealSession({ login, token: 'gho_secreto', sid }, opts.secret ?? CONFIG.sessionSecret, opts.days ?? 7, now);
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

  it('lets in a current session of someone on the allowlist, with the GitHub token', async () => {
    const { sessions, cookie } = await open('Oskr814');

    const session = await readSession(request(cookie), CONFIG, sessions, now + 60_000);

    expect(session).toEqual({ login: 'oskr814', token: 'gho_secreto', sid: 'sid-1' });
    expect(await sessionLogin(request(cookie), CONFIG, sessions, now + 60_000)).toBe('oskr814');
  });

  it('never carries the token in the clear', async () => {
    const { value } = await open();

    expect(value).not.toContain('gho_secreto');
    expect(Buffer.from(value.split('.')[2], 'base64url').toString('latin1')).not.toContain('gho_secreto');
  });

  it('turns away a session the server no longer has, though the cookie still decrypts', async () => {
    const { sessions, cookie } = await open();

    await sessions.remove('sid-1');

    expect(await readSession(request(cookie), CONFIG, sessions, now)).toBeNull();
  });

  it('turns away a session id the server never gave', async () => {
    const { sessions } = await open();
    const forged = sealSession({ login: 'oskr814', token: 'gho_secreto', sid: 'otro' }, CONFIG.sessionSecret, 7, now);

    expect(await readSession(request(`${SESSION_COOKIE}=${forged}`), CONFIG, sessions, now)).toBeNull();
  });

  it('turns away a session id of someone else', async () => {
    const { sessions } = await open('otra');
    const borrowed = sealSession({ login: 'oskr814', token: 'gho_secreto', sid: 'sid-1' }, CONFIG.sessionSecret, 7, now);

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

  it('turns away a cookie of the older formats: signed without a token, or sealed without a session id', async () => {
    const { sessions } = await open();
    const payload = Buffer.from(JSON.stringify({ login: 'oskr814', exp: now + 1e9 })).toString('base64url');
    const signature = createHmac('sha256', CONFIG.sessionSecret).update(payload).digest('base64url');
    const { value } = await open();
    const v2 = value.replace(/^v3\./, 'v2.');

    expect(await readSession(request(`${SESSION_COOKIE}=${payload}.${signature}`), CONFIG, sessions, now)).toBeNull();
    expect(await readSession(request(`${SESSION_COOKIE}=${v2}`), CONFIG, sessions, now)).toBeNull();
  });

  it('ignores the cookie under its old name', async () => {
    const { sessions, value } = await open();

    expect(await readSession(request(`ronin_session=${value}`), CONFIG, sessions, now)).toBeNull();
  });

  it('turns away someone taken off the allowlist, even with a valid session', async () => {
    const { sessions, cookie } = await open();

    expect(await readSession(request(cookie), { ...CONFIG, admins: [], allowedUsers: ['otra'] }, sessions, now)).toBeNull();
  });

  it('lets in an admin whatever the allowlist says, and anyone when it is empty (#106)', async () => {
    const { sessions, cookie } = await open();

    expect((await readSession(request(cookie), { ...CONFIG, allowedUsers: ['otra'] }, sessions, now))?.login).toBe('oskr814');
    expect((await readSession(request(cookie), { ...CONFIG, admins: ['otra'], allowedUsers: [] }, sessions, now))?.login).toBe('oskr814');
  });

  it('is null without a cookie or with garbage', async () => {
    const { sessions } = await open();

    expect(await sessionLogin(request(), CONFIG, sessions, now)).toBeNull();
    expect(await sessionLogin(request(`${SESSION_COOKIE}=nada`), CONFIG, sessions, now)).toBeNull();
  });
});
