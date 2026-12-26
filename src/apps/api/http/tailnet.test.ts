import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { createUser, issueLink, redeemLink } from '@domains/access/accounts.js';
import { hashPassword } from '@domains/access/password.js';
import { forgetAccount } from '@domains/access/account-cache.js';
import { createTailnetHandler } from './tailnet.js';
import { resetAuthLimits, sealSession, type AuthConfig } from './auth.js';
import { memorySessionStore } from './sessions.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
useTestDb(['quotas', 'repo_state', 'portal_users']);

vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/product' }] }));
vi.mock('@apps/api/dashboard/items/github.js', () => ({ repoGithub: async () => undefined }));
// Opening by number asks GitHub what it is: here, nothing.
vi.mock('@apps/api/dashboard/items/issue-doc.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@apps/api/dashboard/items/issue-doc.js')>()),
  itemKindOf: async () => null,
}));

const AUTH: AuthConfig = {
  url: 'https://media.example.ts.net:8443',
  sessionSecret: 's'.repeat(40),
  admins: ['oskr814'],
  // The team (#834): only who is in it gets in.
  allowedUsers: ['valeria', 'nuevo', 'ana'],
  sessionDays: 7,
};
const PASSWORD = 'una-contraseña-larga';
// What access/team.ts would say: oskr814 is an admin, valeria can triage acme/product, nobody else sees anything.
const access = vi.fn(async (s: { login: string; token: string }) =>
  s.login === 'oskr814'
    ? { admin: true, repos: [{ repo: 'acme/product', role: 'admin' as const }] }
    : s.login === 'valeria'
      ? { admin: false, repos: [{ repo: 'acme/product', role: 'todo' as const }] }
      : { admin: false, repos: [] },
);
// «Mis cuentas»: only oskr814 connected their GitHub account.
const connected = vi.fn(async (login: string) => (login === 'oskr814' ? 'gho_conectada' : null));
const send = vi.fn(async () => {});

let server: Server;
let base: string;
// The sessions on the server: a cookie is good only with its own here.
const sessions = memorySessionStore();
let sids = 0;
const sealed = (login: string, now = Date.now()) => {
  const sid = `sid-${++sids}`;
  void sessions.add(sid, { login, expiresAt: now + 7 * 86_400_000 });
  return sealSession({ login, sid }, AUTH.sessionSecret, 7, now);
};
const session = (login = 'oskr814') => `__Host-ronin_session=${sealed(login)}`;
const SESSION_RE = /^__Host-ronin_session=[^;]/;
const sessionOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((c) => SESSION_RE.test(c))!
    .split(';')[0];
const post = (path: string, body: unknown, cookie?: string) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { origin: AUTH.url, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  });

// An account of ronin entering as `login`; with its password set unless `password` is false.
async function account(login: string | undefined, opts: { email?: string; password?: boolean } = {}) {
  const user = await createUser({ email: opts.email ?? `${login ?? 'portal'}@example.com`, name: login ?? 'Portal', grants: [], createdBy: 'oskr814', login });
  if (opts.password === false) return user;
  const { token } = await issueLink(user.id, 'invite');
  return (await redeemLink(token, await hashPassword(PASSWORD)))!;
}

beforeAll(async () => {
  const web = mkdtempSync(join(tmpdir(), 'ronin-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>ronin</title>');
  writeFileSync(join(web, 'app.js'), 'console.log(1)');
  mkdirSync(join(web, 'fonts'));
  writeFileSync(join(tmpdir(), 'ronin-secret.txt'), 'secret');
  const handle = createTailnetHandler(AUTH, { webRoot: web, access, sessions, connected, auth: { send } });
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(async () => {
  await rm(config.portal.dataDir, { recursive: true, force: true });
  forgetAccount();
  resetAuthLimits();
  send.mockClear();
  access.mockClear();
});

describe('tailnet listener', () => {
  it('serves the app without a session — it has no data of its own — with a strict CSP', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>ronin</title>');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    // #610: the GitHub App's manifest is a form the browser posts to GitHub; nowhere else.
    expect(res.headers.get('content-security-policy')).toMatch(/form-action 'self' https:\/\/github\.com$/);
    expect((await fetch(`${base}/app.js`)).headers.get('content-type')).toContain('text/javascript');
  });

  it('answers an app route with the app, and a missing file with 404', async () => {
    expect(await (await fetch(`${base}/i/acme%2Fproduct%23879`)).text()).toContain('<title>ronin</title>');
    expect((await fetch(`${base}/nada.js`)).status).toBe(404);
  });

  it('never serves a file outside the app', async () => {
    for (const path of ['/../ronin-secret.txt', '/%2e%2e/ronin-secret.txt', '/fonts/..%2f..%2fronin-secret.txt']) {
      const res = await fetch(`${base}${path}`);
      expect(await res.text(), path).not.toBe('secret');
    }
  });

  it('asks for a session on the API', async () => {
    expect((await fetch(`${base}/api/snapshot`)).status).toBe(401);
    expect((await fetch(`${base}/api/auth/me`)).status).toBe(401);
    const res = await fetch(`${base}/api/snapshot`, { headers: { cookie: session() } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ me: 'oskr814', repos: ['acme/product'], items: [] });
  });

  it("lets a preview's chat in only with its process's key, never with a session, and not elsewhere (#1084)", async () => {
    // Act
    const withSession = await fetch(`${base}/api/live-relay/vivo1/chat`, { headers: { cookie: session() } });
    const withKey = await fetch(`${base}/api/live-relay/vivo1/chat`, { headers: { 'x-ronin-relay': 'algo', 'x-ronin-relay-login': 'oskr814' } });
    const elsewhere = await fetch(`${base}/api/snapshot`, { headers: { 'x-ronin-relay': 'algo', 'x-ronin-relay-login': 'oskr814' } });

    // Assert
    expect([withSession.status, withKey.status, elsewhere.status]).toEqual([403, 403, 401]);
    expect(access).not.toHaveBeenCalled();
  });

  it('serves evidence only behind the session, and only of a repo of ronin', async () => {
    const path = `${base}/api/evidence/other/repo/abc1234/a.png`;
    expect((await fetch(path)).status).toBe(401);
    expect((await fetch(path, { headers: { cookie: session() } })).status).toBe(404);
  });

  it('refuses a change asked from another site', async () => {
    const res = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: 'https://evil.example', cookie: session() } });
    expect(res.status).toBe(403);
    const ok = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: AUTH.url, cookie: session() } });
    expect(ok.status).toBe(204);
  });

  it('takes an action only from the page itself, as JSON, with a session', async () => {
    const url = `${base}/api/items/${encodeURIComponent('acme/product#12')}/actions`;
    const body = JSON.stringify({ action: 'resolve-conflicts' });
    expect(
      (await fetch(url, { method: 'POST', body, headers: { origin: 'https://evil.example', cookie: session(), 'content-type': 'application/json' } })).status,
    ).toBe(403);
    expect((await fetch(url, { method: 'POST', body, headers: { origin: AUTH.url, 'content-type': 'application/json' } })).status).toBe(401);
    expect(
      (
        await fetch(url, {
          method: 'POST',
          body: 'action=resolve-conflicts',
          headers: { origin: AUTH.url, cookie: session(), 'content-type': 'application/x-www-form-urlencoded' },
        })
      ).status,
    ).toBe(415);
    expect((await fetch(url, { method: 'POST', body: '{', headers: { origin: AUTH.url, cookie: session(), 'content-type': 'application/json' } })).status).toBe(
      400,
    );
    // Not an issue or PR GitHub knows of, nor one with runs.
    expect((await fetch(url, { method: 'POST', body, headers: { origin: AUTH.url, cookie: session(), 'content-type': 'application/json' } })).status).toBe(404);
  });

  it("leaves the request portal's accounts to the dashboard's admins (#114)", async () => {
    const res = await fetch(`${base}/api/portal-admin`, { headers: { cookie: session('valeria') } });
    expect(res.status).toBe(403);
    const admin = await fetch(`${base}/api/portal-admin`, { headers: { cookie: session() } });
    expect(admin.status).toBe(200);
    expect(await admin.json()).toMatchObject({ users: [] });
  });

  it('logs in with the email and the password, into a session sealed in a __Host- cookie', async () => {
    await account('oskr814');

    const res = await post('/api/auth/login', { email: 'OSKR814@example.com', password: PASSWORD });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ login: 'oskr814' });
    expect(res.headers.getSetCookie().find((c) => SESSION_RE.test(c))).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie: sessionOf(res) } });
    expect(await me.json()).toEqual({ login: 'oskr814' });
  });

  it('answers a wrong password and an unknown email the same, without a session', async () => {
    await account('oskr814');

    const wrong = await post('/api/auth/login', { email: 'oskr814@example.com', password: 'otra-cualquiera' });
    const unknown = await post('/api/auth/login', { email: 'nadie@example.com', password: PASSWORD });

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(wrong.headers.getSetCookie().some((c) => SESSION_RE.test(c))).toBe(false);
  });

  it("turns away an account that doesn't enter the dashboard: the portal's only", async () => {
    await account(undefined, { email: 'pide@example.com' });

    const res = await post('/api/auth/login', { email: 'pide@example.com', password: PASSWORD });

    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain('no entra a este tablero');
    expect(res.headers.getSetCookie().some((c) => SESSION_RE.test(c))).toBe(false);
  });

  it('stops guessing one account after five wrong passwords', async () => {
    await account('oskr814');
    for (let i = 0; i < 5; i++) await post('/api/auth/login', { email: 'oskr814@example.com', password: `mal-${i}` });

    const res = await post('/api/auth/login', { email: 'oskr814@example.com', password: PASSWORD });

    expect(res.status).toBe(429);
  });

  it('counts the attempts of a burst before checking them, and not the ones that were right', async () => {
    await account('oskr814', { email: 'oskr@example.com' });

    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => post('/api/auth/login', { email: 'oskr@example.com', password: `mala-clave-${i}` })));

    expect(burst.filter((res) => res.status === 401)).toHaveLength(5);
    expect(burst.filter((res) => res.status === 429)).toHaveLength(7);

    resetAuthLimits();
    for (let i = 0; i < 31; i++) expect((await post('/api/auth/login', { email: 'oskr@example.com', password: PASSWORD })).status).toBe(200);
  });

  it('sends the link for a forgotten password only to an account that enters, and answers the same either way', async () => {
    await account('oskr814');
    await account(undefined, { email: 'pide@example.com' });

    const known = await post('/api/auth/forgot', { email: 'oskr814@example.com' });
    const portal = await post('/api/auth/forgot', { email: 'pide@example.com' });
    const unknown = await post('/api/auth/forgot', { email: 'nadie@example.com' });

    expect([known.status, portal.status, unknown.status]).toEqual([204, 204, 204]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'oskr814@example.com', text: expect.stringContaining(`${AUTH.url}/contrasena?token=`) }),
      'ronin',
    );
  });

  it('says whose password a link sets, sets it, and opens their session', async () => {
    const user = await account('valeria', { password: false });
    const { token } = await issueLink(user.id, 'invite');

    const link = await post('/api/auth/link', { token });
    const set = await post('/api/auth/password', { token, password: PASSWORD });

    expect(await link.json()).toEqual({ name: 'valeria', email: 'valeria@example.com', login: 'valeria', kind: 'invite' });
    expect(set.status).toBe(200);
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie: sessionOf(set) } });
    expect(await me.json()).toEqual({ login: 'valeria' });
    expect((await post('/api/auth/login', { email: 'valeria@example.com', password: PASSWORD })).status).toBe(200);
  });

  it('turns away a link that is no good, and a password too short', async () => {
    const user = await account('valeria', { password: false });
    const { token } = await issueLink(user.id, 'invite');

    const bad = await post('/api/auth/link', { token: 'otro' });
    const badSet = await post('/api/auth/password', { token: 'otro', password: PASSWORD });
    const short = await post('/api/auth/password', { token, password: 'corta' });

    expect(bad.status).toBe(404);
    expect(badSet.status).toBe(404);
    expect(short.status).toBe(400);
  });

  it('ends the session on the server at logout: the same cookie no longer gets in', async () => {
    await account('oskr814');
    const cookie = sessionOf(await post('/api/auth/login', { email: 'oskr814@example.com', password: PASSWORD }));

    const out = await post('/api/auth/logout', {}, cookie);
    const again = await fetch(`${base}/api/snapshot`, { headers: { cookie } });

    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie()[0]).toMatch(/^__Host-ronin_session=;.*Max-Age=0/);
    expect(again.status).toBe(401);
  });

  it('ends every session of the account when its password changes', async () => {
    const user = await account('oskr814');
    const before = sessionOf(await post('/api/auth/login', { email: 'oskr814@example.com', password: PASSWORD }));
    const { token } = await issueLink(user.id, 'reset');

    const changed = await post('/api/auth/password', { token, password: 'otra-contraseña-larga' });

    expect((await fetch(`${base}/api/snapshot`, { headers: { cookie: before } })).status).toBe(401);
    expect((await fetch(`${base}/api/snapshot`, { headers: { cookie: sessionOf(changed) } })).status).toBe(200);
  });

  it('says without a session that it is entered with a password', async () => {
    const res = await fetch(`${base}/api/snapshot`);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'sin sesión', entry: 'password' });
  });

  it('reads a cookie of the GitHub login (v3) as no session', async () => {
    const v3 = `__Host-ronin_session=${sealed('oskr814').replace(/^v4\./, 'v3.')}`;

    const res = await fetch(`${base}/api/snapshot`, { headers: { cookie: v3 } });

    expect(res.status).toBe(401);
  });

  it('acts on GitHub with the account the person connected, and with none otherwise', async () => {
    await fetch(`${base}/api/snapshot`, { headers: { cookie: session('oskr814') } });
    await fetch(`${base}/api/snapshot`, { headers: { cookie: session('valeria') } });

    const asked = access.mock.calls.map(([s]) => s);

    expect(asked).toEqual([
      { login: 'oskr814', token: 'gho_conectada' },
      { login: 'valeria', token: '' },
    ]);
  });

  it('lets in a member who sees no repo yet: the page says how to get some', async () => {
    const res = await fetch(`${base}/api/snapshot`, { headers: { cookie: session('nuevo') } });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ me: 'nuevo', repos: [] });
  });
});

// With one person (#503): no accounts, and their own token until they connect one.
describe('tailnet listener with one person', () => {
  let one: Server;
  let url: string;
  const mine = memorySessionStore();
  const seen = vi.fn(async () => ({ admin: true, repos: [] }));

  beforeAll(async () => {
    const web = mkdtempSync(join(tmpdir(), 'ronin-web-'));
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>ronin</title>');
    let handle: ReturnType<typeof createTailnetHandler> = async () => {};
    one = createServer((req, res) => void handle(req, res));
    await new Promise<void>((resolve) => one.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(one.address() as AddressInfo).port}`;
    const dataDir = mkdtempSync(join(tmpdir(), 'ronin-one-'));
    handle = createTailnetHandler(
      { ...AUTH, url },
      { webRoot: web, access: seen, sessions: mine, connected: async () => null, personal: { login: 'ana', token: () => 'gho_del_dev', dataDir } },
    );
  });

  afterAll(() => new Promise<void>((resolve) => one.close(() => resolve())));

  it('says without a session that it is entered by the link', async () => {
    const res = await fetch(`${url}/api/snapshot`);

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'sin sesión', entry: 'link' });
  });

  it("acts with the dev's own token while they haven't connected an account", async () => {
    await mine.add('sid-ana', { login: 'ana', expiresAt: Date.now() + 86_400_000 });
    const cookie = `__Host-ronin_session=${sealSession({ login: 'ana', sid: 'sid-ana' }, AUTH.sessionSecret, 7)}`;

    await fetch(`${url}/api/snapshot`, { headers: { cookie } });

    expect(seen).toHaveBeenCalledWith({ login: 'ana', token: 'gho_del_dev' });
  });
});
