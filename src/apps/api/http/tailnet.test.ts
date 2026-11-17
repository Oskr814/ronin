import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTailnetHandler } from './tailnet.js';
import { sealSession, type AuthConfig, type GithubOAuth, type TokenLedger } from './auth.js';
import { memorySessionStore } from './sessions.js';
import { GithubUserError, SESSION_REVOKED } from '@platform/github/github-as-user.js';

vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [{ productRepo: 'acme/product' }] }));
vi.mock('@domains/items/github.js', () => ({ repoGithub: async () => undefined }));
// Opening by number asks GitHub what it is: here, nothing.
vi.mock('@platform/github/github.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/github/github.js')>()),
  itemKindOf: async () => null,
}));

const AUTH: AuthConfig = {
  url: 'https://media.example.ts.net:8443',
  githubClientId: 'cid',
  githubClientSecret: 'cs',
  sessionSecret: 's'.repeat(40),
  admins: ['oskr814'],
  allowedUsers: [],
  sessionDays: 7,
};
// What GitHub would say (access/access.ts): oskr814 is an admin, valeria can triage acme/product, nobody else sees anything.
const access = vi.fn(async (s: { login: string }) =>
  s.login === 'oskr814'
    ? { admin: true, repos: [{ repo: 'acme/product', permission: 'admin-del-tablero' as const }] }
    : s.login === 'valeria'
      ? { admin: false, repos: [{ repo: 'acme/product', permission: 'triage' as const }] }
      : { admin: false, repos: [] },
);
const github: GithubOAuth = {
  exchangeCode: vi.fn(async () => ({ token: 'gho_token', scopes: ['repo'] })),
  userLogin: vi.fn(async () => 'Oskr814'),
  revokeToken: vi.fn(async () => {}),
};

const calls: string[] = [];
const ledger: TokenLedger = {
  issued: vi.fn(async (login: string, token: string) => {
    calls.push(`issued ${login} ${token}`);
  }),
  revoked: vi.fn(async (token: string) => {
    calls.push(`revoked ${token}`);
  }),
  needed: vi.fn(async () => false),
};
vi.mocked(github.revokeToken).mockImplementation(async (token: string) => {
  calls.push(`revoke ${token}`);
});

let server: Server;
let base: string;
// The sessions on the server: a cookie is good only with its own here.
const sessions = memorySessionStore();
let sids = 0;
const sealed = (token: string, login: string, now = Date.now()) => {
  const sid = `sid-${++sids}`;
  void sessions.add(sid, { login, expiresAt: now + 7 * 86_400_000 });
  return sealSession({ login, token, sid }, AUTH.sessionSecret, 7, now);
};
const session = (token = 'gho_token', login = 'oskr814') => `__Host-ronin_session=${sealed(token, login)}`;
const SESSION_RE = /^__Host-ronin_session=[^;]/;
// The callback after a login started in this test, with `cookie` besides the login's.
async function logIn(cookie = '') {
  const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
  const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
  const own = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return fetch(`${base}/api/auth/callback?code=c1&state=${state}`, { redirect: 'manual', headers: { cookie: cookie ? `${own}; ${cookie}` : own } });
}
const sessionOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((c) => SESSION_RE.test(c))!
    .split(';')[0];

beforeAll(async () => {
  const web = mkdtempSync(join(tmpdir(), 'ronin-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>ronin</title>');
  writeFileSync(join(web, 'app.js'), 'console.log(1)');
  mkdirSync(join(web, 'fonts'));
  writeFileSync(join(tmpdir(), 'ronin-secret.txt'), 'secret');
  const handle = createTailnetHandler(AUTH, { github, webRoot: web, access, ledger, sessions });
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('tailnet listener', () => {
  it('serves the app without a session — it has no data of its own — with a strict CSP', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>ronin</title>');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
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

  it('serves evidence only behind the session, and only of a repo of ronin', async () => {
    const path = `${base}/api/evidence/other/repo/abc1234/a.png`;
    expect((await fetch(path)).status).toBe(401);
    expect((await fetch(path, { headers: { cookie: session() } })).status).toBe(404);
  });

  it('logs in with GitHub asking for repo: state checked, the token kept only inside the sealed session', async () => {
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
    expect(login.status).toBe(302);
    const location = new URL(login.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(location.searchParams.get('redirect_uri')).toBe(`${AUTH.url}/api/auth/callback`);
    expect(location.searchParams.get('scope')).toBe('repo');
    const state = location.searchParams.get('state')!;
    const stateCookie = login.headers.get('set-cookie')!.split(';')[0];

    const callback = await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, { redirect: 'manual', headers: { cookie: stateCookie } });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/');
    const cookies = callback.headers.getSetCookie();
    const sessionCookie = cookies.find((c) => SESSION_RE.test(c))!;
    expect(sessionCookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect(sessionCookie).not.toContain('gho_token');

    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie: sessionCookie.split(';')[0] } });
    expect(await me.json()).toEqual({ login: 'oskr814' });
  });

  it('goes back after the login to the dashboard page it started on, never to another site', async () => {
    const back = async (next: string) => {
      const login = await fetch(`${base}/api/auth/login?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
      const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
      const cookie = login.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
      const callback = await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, { redirect: 'manual', headers: { cookie } });
      expect(callback.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^__Secure-ronin_oauth_next=; .*Max-Age=0/));
      return callback.headers.get('location');
    };
    expect(await back('/acme/web/pull/12?tab=files')).toBe('/acme/web/pull/12?tab=files');
    expect(await back('//evil.example')).toBe('/');
    expect(await back('/\\evil.example')).toBe('/');
    expect(await back('https://evil.example')).toBe('/');
    expect(await back('/api/auth/logout')).toBe('/');
  });

  it('turns away a callback without the state it started with', async () => {
    const res = await fetch(`${base}/api/auth/callback?code=c1&state=otro`, { redirect: 'manual', headers: { cookie: '__Secure-ronin_oauth_state=uno' } });
    expect(res.status).toBe(400);
  });

  it('lets in someone who can triage a repo on GitHub, though not an admin (#106)', async () => {
    vi.mocked(github.userLogin).mockResolvedValueOnce('Valeria');
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const res = await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: login.headers.get('set-cookie')!.split(';')[0] },
    });
    expect(res.status).toBe(302);
    expect(access).toHaveBeenCalledWith({ login: 'valeria', token: 'gho_token' });
  });

  it('answers 401 to a session that can no longer see any repo', async () => {
    const res = await fetch(`${base}/api/snapshot`, { headers: { cookie: session('gho_x', 'exvaleria') } });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toContain('ningún repositorio');
  });

  it('turns away someone who sees no repo on GitHub', async () => {
    vi.mocked(github.userLogin).mockResolvedValueOnce('intruso');
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const res = await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: login.headers.get('set-cookie')!.split(';')[0] },
    });
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie().some((c) => SESSION_RE.test(c))).toBe(false);
    expect(github.revokeToken).toHaveBeenCalledWith('gho_token', AUTH);
  });

  it('turns away a login that unchecked the repo scope, and revokes its token', async () => {
    vi.mocked(github.exchangeCode).mockResolvedValueOnce({ token: 'gho_sin_repo', scopes: [] });
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const res = await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: login.headers.get('set-cookie')!.split(';')[0] },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('"repo"');
    expect(res.headers.getSetCookie().some((c) => SESSION_RE.test(c))).toBe(false);
    expect(github.revokeToken).toHaveBeenCalledWith('gho_sin_repo', AUTH);
  });

  it('revokes the token of the session the browser had when it logs in again, expired or not', async () => {
    const again = async (cookie: string) => {
      const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
      const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
      const res = await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, {
        redirect: 'manual',
        headers: { cookie: `${login.headers.get('set-cookie')!.split(';')[0]}; ${cookie}` },
      });
      expect(res.status).toBe(302);
    };
    vi.mocked(github.revokeToken).mockClear();
    await again(session('gho_viejo'));
    await vi.waitFor(() => expect(github.revokeToken).toHaveBeenCalledWith('gho_viejo', AUTH));
    vi.mocked(github.revokeToken).mockClear();
    await again(`__Host-ronin_session=${sealed('gho_vencido', 'oskr814', Date.now() - 8 * 86_400_000)}`);
    await vi.waitFor(() => expect(github.revokeToken).toHaveBeenCalledWith('gho_vencido', AUTH));
    vi.mocked(github.revokeToken).mockClear();
    await again(session('gho_token'));
    expect(github.revokeToken).not.toHaveBeenCalled();
  });

  // The ledger moves the deploy decisions waiting on the old token first, and
  // only then is the old token revoked.
  it("keeps the new token before revoking the browser's previous one, and forgets that one", async () => {
    calls.length = 0;
    const login = await fetch(`${base}/api/auth/login`, { redirect: 'manual' });
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    await fetch(`${base}/api/auth/callback?code=c1&state=${state}`, {
      redirect: 'manual',
      headers: { cookie: `${login.headers.get('set-cookie')!.split(';')[0]}; ${session('gho_anterior')}` },
    });
    await vi.waitFor(() => expect(calls).toEqual(['issued oskr814 gho_token', 'revoke gho_anterior', 'revoked gho_anterior']));
  });

  it('on logout, leaves on GitHub a token a deploy decision still needs', async () => {
    calls.length = 0;
    vi.mocked(ledger.needed).mockResolvedValueOnce(true);
    const res = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: AUTH.url, cookie: session('gho_decision') } });
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie()[0]).toMatch(/^__Host-ronin_session=;.*Max-Age=0/);
    expect(ledger.needed).toHaveBeenCalledWith('oskr814', 'gho_decision');
    expect(calls).toEqual([]);
  });

  it('revokes the token on logout, and clears the cookie even if GitHub fails', async () => {
    const ok = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: AUTH.url, cookie: session('gho_salir') } });
    expect(ok.status).toBe(204);
    expect(github.revokeToken).toHaveBeenCalledWith('gho_salir', AUTH);
    expect(ledger.revoked).toHaveBeenCalledWith('gho_salir');
    vi.mocked(github.revokeToken).mockRejectedValueOnce(new Error('GitHub caído'));
    const failed = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: AUTH.url, cookie: session('gho_otro') } });
    expect(failed.status).toBe(204);
    expect(failed.headers.getSetCookie()[0]).toMatch(/^__Host-ronin_session=;.*Max-Age=0/);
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

  it('opens one session on the server at login, the only one of that person', async () => {
    session('gho_antes');

    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie: sessionOf(await logIn()) } });

    expect(me.status).toBe(200);
    expect(await sessions.removeLogin('oskr814')).toBe(1);
  });

  it('ends the session on the server at logout: the same cookie no longer gets in', async () => {
    const cookie = sessionOf(await logIn());

    const out = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { origin: AUTH.url, cookie } });
    const again = await fetch(`${base}/api/snapshot`, { headers: { cookie } });

    expect(out.status).toBe(204);
    expect(again.status).toBe(401);
  });

  it('ends every earlier session of the person when they log in again', async () => {
    const laptop = session('gho_portatil');
    const phone = session('gho_telefono');
    const someoneElse = session('gho_token', 'valeria');

    const fresh = sessionOf(await logIn());

    expect((await fetch(`${base}/api/snapshot`, { headers: { cookie: laptop } })).status).toBe(401);
    expect((await fetch(`${base}/api/snapshot`, { headers: { cookie: phone } })).status).toBe(401);
    expect((await fetch(`${base}/api/snapshot`, { headers: { cookie: fresh } })).status).toBe(200);
    expect((await fetch(`${base}/api/snapshot`, { headers: { cookie: someoneElse } })).status).toBe(200);
  });

  it('ends the session on the server when GitHub no longer takes the token', async () => {
    const cookie = session('gho_revocado');
    access.mockRejectedValueOnce(new GithubUserError(SESSION_REVOKED, true));

    const refused = await fetch(`${base}/api/snapshot`, { headers: { cookie } });
    const after = await fetch(`${base}/api/snapshot`, { headers: { cookie } });

    expect(refused.status).toBe(401);
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({ error: 'sin sesión' });
  });

  it('ignores a cookie of the previous version, under the old name, but revokes its token at the next login and clears it', async () => {
    const legacy = `ronin_session=${sealed('gho_nombre_viejo', 'oskr814').replace(/^v3\./, 'v2.')}`;
    vi.mocked(github.revokeToken).mockClear();

    const refused = await fetch(`${base}/api/snapshot`, { headers: { cookie: legacy } });
    const callback = await logIn(legacy);

    expect(refused.status).toBe(401);
    expect(callback.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^ronin_session=;.*Max-Age=0/));
    await vi.waitFor(() => expect(github.revokeToken).toHaveBeenCalledWith('gho_nombre_viejo', AUTH));
  });

  it("leaves the request portal's accounts to the dashboard's admins (#114)", async () => {
    const res = await fetch(`${base}/api/portal-admin`, { headers: { cookie: session('gho_token', 'valeria') } });
    expect(res.status).toBe(403);
    const admin = await fetch(`${base}/api/portal-admin`, { headers: { cookie: session() } });
    expect(admin.status).toBe(200);
    expect(await admin.json()).toMatchObject({ users: [] });
  });
});
