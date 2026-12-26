import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { createUser, issueLink, redeemLink, setLogin, updateUser } from '@domains/access/accounts.js';
import { forgetAccount } from '@domains/access/account-cache.js';
import { hashPassword } from '@domains/access/password.js';
import type { PortalUser } from '@domains/access/types.js';
import { deliverPage } from '@domains/portal/fast-prototype/rounds.js';
import { createRequest, getRequest, updateRequest } from '@domains/portal/requests.js';
import { dashboardApp } from '../routes.js';
import { resetAuthLimits, type AuthConfig } from './auth.js';
import { memorySessionStore } from './sessions.js';
import { createTailnetHandler } from './tailnet.js';

// The role Pedidos in the dashboard (#1467): what it enters to, and that
// nothing of the team's is reachable with it.

useTestDb(['portal_requests', 'portal_users', 'portal_updates', 'quotas', 'repo_state']);

const REPO = 'northwind/shoppingcart';
vi.mock('@platform/config/repos.js', () => ({
  loadRepos: async () => [
    { productRepo: REPO, productRepoPath: '/x', portal: { name: 'Northwind', apps: { backoffice: { name: 'Backoffice' }, webapp: { name: 'Webapp' } } } },
  ],
}));
const launch = vi.hoisted(() => vi.fn(async (_n: number) => {}));
vi.mock('@domains/portal/launch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/portal/launch.js')>()),
  launchPortalWorker: launch,
}));
const launched = vi.hoisted(() => vi.fn());
vi.mock('@platform/workers/worker-launch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/workers/worker-launch.js')>()),
  launchWorker: launched,
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

const AUTH: AuthConfig = {
  url: 'https://media.example.ts.net:8443',
  sessionSecret: 's'.repeat(40),
  admins: ['oskr814'],
  allowedUsers: ['valeria'],
  sessionDays: 7,
};
const PASSWORD = 'una-contraseña-larga';
const access = vi.fn(async () => ({ admin: true, repos: [{ repo: REPO, role: 'admin' as const }] }));
const connected = vi.fn(async () => 'gho_conectada');
const send = vi.fn(async (_mail: { to: string; text: string }) => {});

let server: Server;
let base: string;

const call = (method: string, path: string, opts: { cookie?: string; body?: unknown; origin?: string } = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(method === 'GET' ? {} : { origin: opts.origin ?? AUTH.url, 'content-type': 'application/json' }),
    },
    ...(method === 'GET' ? {} : { body: JSON.stringify(opts.body ?? {}) }),
  });

async function account(email: string, opts: { asks?: boolean } = {}): Promise<PortalUser> {
  const user = await createUser({
    email,
    name: 'Laura',
    grants: [{ repo: REPO, app: 'backoffice' }],
    createdBy: 'oskr814',
    asksInDashboard: opts.asks ?? true,
  });
  const { token } = await issueLink(user.id, 'invite');

  return (await redeemLink(token, await hashPassword(PASSWORD)))!;
}

const login = (email: string) => call('POST', '/api/auth/login', { body: { email, password: PASSWORD } });
const cookieOf = (res: Response) => res.headers.getSetCookie()[0].split(';')[0];

async function entered(email = 'laura@example.com') {
  const user = await account(email);

  return { user, cookie: cookieOf(await login(email)) };
}

beforeAll(async () => {
  const handle = createTailnetHandler(AUTH, { access, connected, sessions: memorySessionStore(), auth: { send } });
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(async () => {
  await getDb().deleteFrom('portal_users').execute();
  forgetAccount();
  resetAuthLimits();
  vi.clearAllMocks();
  Object.assign(config, { requestsInDashboard: true });
});

afterEach(() => {
  Object.assign(config, { requestsInDashboard: false });
});

describe('entering with the role Pedidos', () => {
  it('opens a session that says who asks, without a login of the team', async () => {
    const { cookie } = await entered();

    const me = await call('GET', '/api/auth/me', { cookie });

    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ asker: true, name: 'Laura' });
  });

  it('refuses an account without the role, and everyone with the setting off', async () => {
    await account('portal@example.com', { asks: false });
    await account('laura@example.com');

    const without = await login('portal@example.com');
    Object.assign(config, { requestsInDashboard: false });
    const off = await login('laura@example.com');

    expect(without.status).toBe(403);
    expect(off.status).toBe(403);
  });

  it.each([
    ['the setting is turned off', async () => void Object.assign(config, { requestsInDashboard: false })],
    ['the role is taken away', async (user: PortalUser) => void (await updateUser(user.id, { asksInDashboard: false }))],
    ['the account is disabled', async (user: PortalUser) => void (await updateUser(user.id, { disabled: true }))],
    ['the account joins the team', async (user: PortalUser) => void (await setLogin(user.id, 'laura'))],
  ])('ends the open session when %s', async (_why, change) => {
    const { user, cookie } = await entered();

    await change(user);
    forgetAccount();

    expect((await call('GET', '/api/portal/me', { cookie })).status).toBe(401);
  });

  it('sets the password from a link of the dashboard, and sends one when it was forgotten', async () => {
    const user = await createUser({ email: 'laura@example.com', name: 'Laura', grants: [], createdBy: 'oskr814', asksInDashboard: true });
    const { token } = await issueLink(user.id, 'invite');

    const link = await call('POST', '/api/auth/link', { body: { token } });
    const set = await call('POST', '/api/auth/password', { body: { token, password: PASSWORD } });
    await call('POST', '/api/auth/forgot', { body: { email: user.email } });

    expect(await link.json()).toEqual({ name: 'Laura', email: 'laura@example.com', kind: 'invite' });
    expect(set.status).toBe(200);
    expect((await call('GET', '/api/portal/me', { cookie: cookieOf(set) })).status).toBe(200);
    expect(send.mock.calls[0][0].text).toContain(`${AUTH.url}/contrasena?token=`);
  });
});

describe('what the role Pedidos reaches', () => {
  // Every route of the dashboard's API, with something in place of its parameters.
  const routes = [
    ...new Map(
      dashboardApp.routes
        .filter((r) => r.method !== 'ALL')
        .map((r) => [`${r.method} ${r.path}`, { method: r.method, path: r.path.replace(/:\w+(\{[^}]*\})?\??/g, '1').replace(/\*/g, 'x') }]),
    ).values(),
  ];

  it('none of the routes of the dashboard, each one as if it did not exist', async () => {
    const { cookie } = await entered();
    const reached: string[] = [];

    for (const { method, path } of routes) {
      const res = await call(method, path, { cookie });
      const said = await res.text();
      if (res.status !== 404 || said !== '{"error":"no existe"}') reached.push(`${method} ${path}: ${res.status}`);
    }

    expect(routes.length).toBeGreaterThan(100);
    expect(reached).toEqual([]);
    // Not even who sees what was worked out, nor anyone's GitHub account.
    expect(access).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
  });

  it('their requests: what they can ask in, a new one, and the list', async () => {
    const { cookie } = await entered();

    const me = (await (await call('GET', '/api/portal/me', { cookie })).json()) as { apps: Array<{ app: string }> };
    const asked = await call('POST', '/api/portal/requests', { cookie, body: { repo: REPO, app: 'backoffice', text: 'Un filtro' } });
    const other = await call('POST', '/api/portal/requests', { cookie, body: { repo: REPO, app: 'webapp', text: 'Un filtro' } });
    const list = (await (await call('GET', '/api/portal/requests', { cookie })).json()) as unknown[];

    expect(me.apps.map((a) => a.app)).toEqual(['backoffice']);
    expect(asked.status).toBe(200);
    expect(launch).toHaveBeenCalledOnce();
    expect(other.status).toBe(400);
    expect(list).toHaveLength(1);
  });

  it('a request with what happened to it, and the emails they want', async () => {
    const { user, cookie } = await entered();
    const mine = await createRequest({ userId: user.id, repo: REPO, app: 'backoffice', text: 'Un filtro', images: [] });

    const read = (await (await call('GET', `/api/portal/requests/${mine.number}`, { cookie })).json()) as { kind: unknown; history: unknown[] };
    const mails = await call('POST', '/api/portal/mails', { cookie, body: { deployed: false } });

    expect(read).toMatchObject({ kind: null, history: [{ step: 'opened' }] });
    expect(await mails.json()).toMatchObject({ mails: { deployed: false } });
  });

  it("not a change to someone else's request, nor one asked from another site", async () => {
    const { cookie } = await entered();
    const theirs = await createRequest({ userId: 'otra', repo: REPO, app: 'backoffice', text: 'Lo de otra persona', images: [] });

    const cancelled = await call('POST', `/api/portal/requests/${theirs.number}/cancel`, { cookie });
    const foreign = await call('POST', '/api/portal/requests', {
      cookie,
      origin: 'https://otro.example.com',
      body: { repo: REPO, app: 'backoffice', text: 'x' },
    });

    expect(cancelled.status).toBe(404);
    expect(foreign.status).toBe(403);
  });
});

describe("another person's request", () => {
  const theirs = (userId: string, over = {}) => createRequest({ userId, repo: REPO, app: 'backoffice', text: 'Lo de otra persona', images: [], ...over });

  it('is read whole and nothing more, and tells them when it is there', async () => {
    const owner = await account('otra@example.com');
    const { user, cookie } = await entered();
    const { number: n } = await theirs(owner.id);
    await updateRequest(n, (r) => void (r.status = 'asking'));

    const read = (await (await call('GET', `/api/portal/requests/${n}`, { cookie })).json()) as Record<string, unknown>;
    const refused = await Promise.all([
      call('POST', `/api/portal/requests/${n}/messages`, { cookie, body: { text: 'x' } }),
      call('POST', `/api/portal/requests/${n}/cancel`, { cookie }),
      call('POST', `/api/portal/requests/${n}/similar`, { cookie, body: { same: true } }),
    ]);
    const followed = await call('POST', `/api/portal/requests/${n}/follow`, { cookie, body: { on: true } });

    expect(read).toMatchObject({ asker: 'Laura', cancellable: false, takeBack: null, messages: [{ text: 'Lo de otra persona' }] });
    expect(refused.map((r) => r.status)).toEqual([404, 404, 404]);
    expect(await followed.json()).toMatchObject({ following: true });
    expect((await getRequest(n))!.followers).toEqual([user.id]);
  });

  it('is not there when it is of an application they cannot ask in, or only a conversation', async () => {
    const owner = await account('otra@example.com');
    const { cookie } = await entered();
    const [elsewhere, talk] = [await theirs(owner.id, { app: 'webapp' }), await theirs(owner.id, { inDashboard: true })];

    const answers = await Promise.all([
      call('GET', `/api/portal/requests/${elsewhere.number}`, { cookie }),
      call('GET', `/api/portal/requests/${talk.number}`, { cookie }),
      call('POST', `/api/portal/requests/${talk.number}/follow`, { cookie, body: { on: true } }),
    ]);

    expect(answers.map((r) => r.status)).toEqual([404, 404, 404]);
  });

  it('comes in the list of the ones that exist, as it is now, and theirs without a name', async () => {
    const owner = await account('otra@example.com');
    const { user, cookie } = await entered();
    const [other, own] = [await theirs(owner.id), await theirs(user.id)];
    const { number } = await theirs(user.id, { inDashboard: true });
    const refs = [other, own].map(({ number: n, title }) => ({ number: n, title }));
    await updateRequest(number, (r) => {
      r.status = 'asking';
      r.messages.push({ id: 2, from: 'ronin', text: 'Hay pedidos parecidos:', images: [], at: '', similar: refs });
    });

    const read = (await (await call('GET', `/api/portal/requests/${number}`, { cookie })).json()) as { messages: Array<{ similar?: unknown }> };
    const said = await call('POST', `/api/portal/requests/${number}/similar`, { cookie, body: { same: true } });

    expect(read).toMatchObject({ talk: true, asksIfSame: true });
    expect(read.messages.at(-1)!.similar).toMatchObject([
      { number: other.number, by: 'Laura', status: 'thinking' },
      { number: own.number, by: null },
    ]);
    expect(await said.json()).toMatchObject({ status: 'answered', asksIfSame: false });
  });
});

describe('the prototype of a request, live', () => {
  async function shown(userId: string) {
    const { number } = await createRequest({ userId, repo: REPO, app: 'backoffice', text: 'Un filtro', images: [], inDashboard: true });
    await updateRequest(number, (r) => {
      r.verdict = { kind: 'minor', proposal: 'Un filtro', instruction: 'Un filtro', summary: 'lo técnico', at: '' };
    });
    await deliverPage(number, 1, {
      html: '<html><body><main>uno</main><script>alert(1)</script></body></html>',
      said: 'Muestra el filtro.',
      team: ['Falta el texto'],
    });

    return { number, live: `/api/portal/requests/${number}/prototypes/1/live` };
  }

  it('opens with only the chat allowed to run, and what is asked goes in the conversation', async () => {
    const { user, cookie } = await entered();
    const { number, live } = await shown(user.id);

    const page = await call('GET', live, { cookie });
    const asked = await call('POST', `${live}/ask`, { cookie, body: { text: 'Más grande', pick: { label: '<b> «Total»', selector: 'main > b' } } });
    const state = await call('GET', `${live}/state`, { cookie });

    const csp = page.headers.get('content-security-policy')!;
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1];
    expect(csp).toContain("default-src 'none'");
    expect(await page.text()).toContain(`<script nonce="${nonce}" src="/__ronin/loader.js" data-api="${live}" data-version="1" defer></script></body>`);
    expect(asked.status).toBe(200);
    expect(launched).toHaveBeenCalledWith('domains/portal/fast-prototype/live-worker', { number });
    const view = (await state.json()) as { messages: unknown[] };
    expect(view).toMatchObject({ edits: true, closed: false, working: true, proto: { n: 1, request: number, version: 1 } });
    expect(view.messages.at(-1)).toMatchObject({ text: 'Más grande', status: 'queued', refs: [{ element: { label: '«Total»' } }] });
    expect(JSON.stringify(view)).not.toContain('Falta el texto');
  });

  it("answers another person's as one that does not exist, and changes nothing", async () => {
    const owner = await account('otra@example.com');
    const { cookie } = await entered();
    const { number, live } = await shown(owner.id);

    const answers = await Promise.all([
      call('GET', live, { cookie }),
      call('GET', `${live}/state`, { cookie }),
      call('GET', `${live}/events`, { cookie }),
      call('POST', `${live}/ask`, { cookie, body: { text: 'x' } }),
    ]);

    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404]);
    expect((await getRequest(number))!.messages.some((m) => m.live)).toBe(false);
  });

  it('goes on in the dashboard when it is asked there', async () => {
    const { cookie } = await entered();

    const res = await call('POST', '/api/portal/requests', { cookie, body: { repo: REPO, app: 'backoffice', text: 'Un filtro por fecha' } });

    const { number } = (await res.json()) as { number: number };
    expect((await getRequest(number))!.inDashboard).toBe(true);
  });
});

describe('the chat of a request', () => {
  const ask = async (userId: string, over = {}) =>
    createRequest({ userId, repo: REPO, app: 'backoffice', text: 'Un filtro', images: [], inDashboard: true, ...over });

  it('stops what is being done, and says the request waits for them', async () => {
    const { user, cookie } = await entered();
    const { number: n } = await ask(user.id);

    const before = (await (await call('GET', `/api/portal/requests/${n}`, { cookie })).json()) as Record<string, unknown>;
    const stopped = await call('POST', `/api/portal/requests/${n}/stop`, { cookie });
    const again = await call('POST', `/api/portal/requests/${n}/stop`, { cookie });

    expect(before).toMatchObject({ interruptible: true, takeBack: { message: 1 }, doing: [] });
    expect(await stopped.json()).toMatchObject({ status: 'asking', stopped: true, interruptible: false });
    expect(again.status).toBe(400);
  });

  it('takes a message written meanwhile, and gives it back', async () => {
    const { user, cookie } = await entered();
    const { number: n } = await ask(user.id);

    const sent = (await (await call('POST', `/api/portal/requests/${n}/messages`, { cookie, body: { text: 'Y por fecha' } })).json()) as {
      takeBack: { message: number };
    };
    const back = await call('POST', `/api/portal/requests/${n}/withdraw`, { cookie, body: { message: sent.takeBack.message } });

    expect(launch).toHaveBeenCalledWith(n);
    expect(((await back.json()) as { messages: unknown[] }).messages).toHaveLength(1);
  });

  it('starts no more than the ones that can be worked at once: those waiting for them do not count', async () => {
    const { user, cookie } = await entered();
    const start = () => call('POST', '/api/portal/requests', { cookie, body: { repo: REPO, app: 'backoffice', text: 'Otro' } });
    const [first] = [await ask(user.id), await ask(user.id), await ask(user.id)];

    const over = await start();
    await updateRequest(first!.number, (r) => void (r.status = 'interviewing'));
    const free = await start();

    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toContain('cuando termine uno');
    expect(free.status).toBe(200);
  });

  it("does not exist for another person's", async () => {
    const other = await account('otra@example.com');
    const { cookie } = await entered();
    const { number: n } = await ask(other.id);

    const stop = await call('POST', `/api/portal/requests/${n}/stop`, { cookie });
    const withdraw = await call('POST', `/api/portal/requests/${n}/withdraw`, { cookie, body: { message: 1 } });

    expect([stop.status, withdraw.status]).toEqual([404, 404]);
    expect((await getRequest(n))!.status).toBe('thinking');
  });
});
