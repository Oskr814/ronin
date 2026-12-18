import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookieValue, COOKIE, createLiveProxy, injectLoader, samePath, withoutOurCookie, type Relay, type Viewer } from '../proxy.js';

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

describe('the cookie and the page', () => {
  it('reads our cookie and leaves the app only its own', () => {
    const header = `theme=dark; ${COOKIE}=abc; sid=1`;

    expect(cookieValue(header)).toBe('abc');
    expect(withoutOurCookie(header)).toBe('theme=dark; sid=1');
    expect(withoutOurCookie(`${COOKIE}=abc`)).toBeUndefined();
  });

  it('puts the loader before </body>, or at the end', () => {
    expect(injectLoader('<html><body><p>x</p></body></html>')).toBe('<html><body><p>x</p><script src="/__ronin/loader.js" defer></script></body></html>');
    expect(injectLoader('<p>x</p>')).toBe('<p>x</p><script src="/__ronin/loader.js" defer></script>');
  });

  it('goes back only to a path of the preview', () => {
    expect(samePath('/pedidos?x=1')).toBe('/pedidos?x=1');
    expect(samePath('//evil.example')).toBe('/');
    expect(samePath('https://evil.example')).toBe('/');
    expect(samePath(null)).toBe('/');
  });
});

describe('the proxy in front of the app', () => {
  let app: Server;
  let proxy: Server;
  let base: string;
  let seen: Array<{ url: string; cookie?: string }>;
  // The dashboard's API, as the process asks it (relay.ts).
  const relay = vi.fn<Relay>(async (asked) => ({ status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify({ asked: asked.path }) }));
  const touch = vi.fn();
  let tokens: Map<string, Viewer>;

  beforeEach(async () => {
    seen = [];
    tokens = new Map<string, Viewer>([
      ['own', { login: 'ana-dev', role: 'owner' }],
      ['see', { login: 'luis-qa', role: 'viewer' }],
    ]);
    app = createServer((req, res) => {
      seen.push({ url: req.url ?? '', ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}) });
      if (req.url === '/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('1');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<html><body><h1>Pedidos</h1></body></html>');
    });
    const target = await listen(app);
    const web = mkdtempSync(join(tmpdir(), 'live-web-'));
    mkdirSync(join(web, 'assets'));
    writeFileSync(join(web, 'index.html'), '<div id=root></div>');
    writeFileSync(join(web, 'loader.js'), '/* loader */');
    proxy = createLiveProxy({
      target,
      relay,
      touch,
      enter: async (token) => {
        const viewer = tokens.get(token) ?? null;
        tokens.delete(token);
        return viewer;
      },
      webRoot: web,
    });
    base = `http://127.0.0.1:${await listen(proxy)}`;
  });

  afterEach(() => {
    proxy.closeAllConnections();
    proxy.close();
    app.close();
  });

  const enter = async (token: string) => {
    const res = await fetch(`${base}/__ronin/enter?t=${token}`, { redirect: 'manual' });
    return { res, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]! };
  };
  const page = (cookie?: string) => fetch(`${base}/pedidos`, { headers: { 'sec-fetch-dest': 'document', ...(cookie ? { cookie } : {}) } });

  it('leaves the preview as it is without the session cookie', async () => {
    const html = await (await page()).text();

    expect(html).toBe('<html><body><h1>Pedidos</h1></body></html>');
    expect((await fetch(`${base}/__ronin/chat`)).status).toBe(403);
  });

  it('spends the link once, leaves an HttpOnly cookie and goes to the app', async () => {
    const { res, cookie } = await enter('own');

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax/);
    expect(cookie.startsWith(`${COOKIE}=`)).toBe(true);
    expect((await enter('own')).res.status).toBe(403);
  });

  it('puts the chat in the app pages, only those, and never gives the app our cookie', async () => {
    const { cookie } = await enter('own');

    const html = await (await page(`theme=dark; ${cookie}`)).text();
    const js = await (await fetch(`${base}/app.js`, { headers: { cookie } })).text();

    expect(html).toContain('<script src="/__ronin/loader.js" defer></script></body>');
    expect(js).toBe('1');
    expect(seen.map((s) => s.cookie)).toEqual(['theme=dark', undefined]);
    expect(await (await fetch(`${base}/__ronin/loader.js`, { headers: { cookie } })).text()).toBe('/* loader */');
  });

  it("hands the chat's API to the dashboard's as whoever entered, a change only with the chat header (#1084)", async () => {
    // Arrange
    relay.mockClear();
    touch.mockClear();
    const { cookie } = await enter('own');
    const body = JSON.stringify({ clientId: 'm1', text: 'Más aire', mode: 'change' });
    const write = (headers: Record<string, string>) =>
      fetch(`${base}/__ronin/api/chat/messages`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers }, body });

    // Act
    const bare = await write({});
    const written = await write({ 'x-ronin-live': '1' });
    const read = await fetch(`${base}/__ronin/api/chat?before=4`, { headers: { cookie } });
    const elsewhere = await fetch(`${base}/__ronin/api/../settings`, { headers: { cookie } });

    // Assert
    expect([bare.status, written.status, read.status, elsewhere.status]).toEqual([403, 200, 200, 404]);
    expect(await read.json()).toEqual({ asked: 'chat?before=4' });
    expect(relay.mock.calls.map(([asked]) => asked)).toEqual([
      { method: 'POST', path: 'chat/messages', body, login: 'ana-dev' },
      { method: 'GET', path: 'chat?before=4', body: null, login: 'ana-dev' },
    ]);
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it('says so when the API does not answer', async () => {
    // Arrange
    const { cookie } = await enter('see');
    relay.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    // Act
    const res = await fetch(`${base}/__ronin/api/chat`, { headers: { cookie } });

    // Assert
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'No se pudo hablar con ronin. Se puede volver a intentar.' });
  });

  it('has no way in for anyone without the chat, not even the old control channel', async () => {
    // Arrange
    relay.mockClear();

    // Act
    const control = await fetch(`${base}/__ronin/control/discard`, { method: 'POST', headers: { 'x-ronin-control': 'algo' } });
    const chat = await fetch(`${base}/__ronin/chat`);
    const api = await fetch(`${base}/__ronin/api/chat`);

    // Assert
    expect([control.status, chat.status, api.status]).toEqual([403, 403, 403]);
    expect(relay).not.toHaveBeenCalled();
  });

  it('passes a websocket through to the app', async () => {
    const upgraded = new Promise<string>((resolve) => {
      app.on('upgrade', (req, socket) => {
        socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        resolve(String(req.headers.cookie ?? ''));
      });
    });
    const { cookie } = await enter('own');
    const { request } = await import('node:http');

    await new Promise<void>((resolve) => {
      const req = request(`${base}/_hmr`, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', cookie: `a=1; ${cookie}` } });
      req.on('upgrade', (_res, socket) => {
        socket.destroy();
        resolve();
      });
      req.end();
    });

    expect(await upgraded).toBe('a=1');
  });
});
