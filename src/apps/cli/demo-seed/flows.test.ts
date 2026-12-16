import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSeed } from './world.js';
import { runFlows } from './flows.js';

// What `demo-seed flows` asks of the dashboard (#1018), against a fake one:
// the order, the session's cookie sent back by hand, and the stop on an error.

const REPO = 'northwind/shoppingcart';
const COOKIE = '__Host-ronin_session=v4.sesion';

interface Call {
  method: string;
  path: string;
  cookie: string;
  body: unknown;
}

let server: Server | undefined;

afterEach(() => {
  server?.close();
  server = undefined;
});

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');

  return text ? (JSON.parse(text) as unknown) : null;
}

// A dashboard whose delegated issue gets its pull request after `prAfter`
// snapshots. Its items as the server builds them (apps/api/dashboard/items/
// list.ts, buildItems): an issue's id is `<repo>#<n>`, delegated or not, and
// its open pull request is `pr`, a PrView.
async function dashboard(opts: { prAfter?: number; fail?: string } = {}): Promise<{ url: string; calls: Call[] }> {
  const calls: Call[] = [];
  const seed = loadSeed();
  let snapshots = 0;
  server = createServer((req, res) => {
    void body(req).then((parsed) => {
      const path = req.url ?? '/';
      calls.push({ method: req.method ?? 'GET', path, cookie: req.headers.cookie ?? '', body: parsed });
      const reply = (status: number, value: unknown, headers: Record<string, string> = {}) =>
        res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));

      if (opts.fail && path.startsWith(opts.fail)) return reply(500, { error: 'algo se rompió' });
      if (path === '/api/auth/forgot') return reply(200, { ok: true });
      if (path === '/api/auth/login') return reply(200, { login: 'demo-admin' }, { 'set-cookie': `${COOKIE}; Path=/; HttpOnly; Secure; SameSite=Lax` });
      if (req.headers.cookie !== COOKIE) return reply(401, { error: 'sin sesión' });
      if (path === '/api/snapshot') {
        snapshots += 1;
        const items = seed.issues.map((issue, i) => ({
          id: `${REPO}#${i + 1}`,
          repo: REPO,
          number: i + 1,
          kind: 'issue',
          title: issue.title,
          url: `https://github.example/${REPO}/issues/${i + 1}`,
          status: 'open',
          runs: 0,
          listed: false,
          ...(issue.then === 'delegate' && snapshots > (opts.prAfter ?? 1)
            ? {
                pr: {
                  number: 9,
                  title: 'La lista de pedidos se filtra por estado',
                  url: '',
                  author: 'ronin-demo',
                  isDraft: false,
                  reviewDecision: null,
                  checks: [],
                },
              }
            : {}),
        }));

        return reply(200, { items });
      }

      reply(200, {});
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, calls };
}

describe('demo-seed flows', () => {
  it('entra, conecta la cuenta de ana, delega, comenta, pide el spec, pide un enlace de contraseña y espera el pull request', async () => {
    const seed = loadSeed();
    const { url, calls } = await dashboard({ prAfter: 2 });
    const said: string[] = [];

    await runFlows({ dashboardUrl: url, seed, pollMs: 5, log: (line) => said.push(line) });

    const posts = calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body]);
    const delegated = encodeURIComponent(`${REPO}#${seed.issues.findIndex((i) => i.then === 'delegate') + 1}`);
    const commented = encodeURIComponent(`${REPO}#${seed.issues.findIndex((i) => i.then === 'comment') + 1}`);
    const spec = `${REPO}#${seed.issues.findIndex((i) => i.then === 'spec') + 1}`;
    expect(posts).toEqual([
      ['/api/auth/login', { email: 'persona@gmail.com', password: 'demo-admin-1234' }],
      ['/api/settings/my-accounts/github', { token: seed.people.find((p) => p.login === 'ana')!.token }],
      [`/api/items/${delegated}/actions`, { action: 'assign' }],
      [`/api/items/${commented}/comment`, { on: 'issue', text: expect.any(String) }],
      ['/api/spec', { item: spec, text: expect.any(String) }],
      ['/api/auth/forgot', { email: 'lectura@gmail.com' }],
    ]);
    expect(calls.filter((c) => !c.path.startsWith('/api/auth/')).every((c) => c.cookie === COOKIE)).toBe(true);
    expect(calls.filter((c) => c.path === '/api/snapshot')).toHaveLength(3);
    expect(said.at(-1)).toBe('La demo está lista');
  });

  it('una respuesta con error la detiene y dice qué paso falló', async () => {
    const seed = loadSeed();
    const { url } = await dashboard({ fail: '/api/settings/my-accounts/github' });

    const flows = runFlows({ dashboardUrl: url, seed, pollMs: 5, log: () => {} });

    await expect(flows).rejects.toThrow(/cuenta de GitHub.*500.*algo se rompió/s);
  });

  it('si el pull request no llega a tiempo, lo dice', async () => {
    const seed = loadSeed();
    const { url } = await dashboard({ prAfter: Number.POSITIVE_INFINITY });

    const flows = runFlows({ dashboardUrl: url, seed, pollMs: 5, timeoutMs: 50, log: () => {} });

    await expect(flows).rejects.toThrow(/pull request/);
  });
});
