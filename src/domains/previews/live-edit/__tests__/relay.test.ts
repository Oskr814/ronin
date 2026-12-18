import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiRelay, RELAY_KEY, RELAY_LOGIN } from '../relay.js';

// The way from a preview's chat to the dashboard's API (#1084): the process's
// key and who entered, on every request, under the session's path.

describe("the preview's chat, to the dashboard's API", () => {
  let api: Server;
  let base: string;
  let seen: Array<{ method: string; url: string; key: unknown; login: unknown; body: string }>;

  beforeEach(async () => {
    seen = [];
    api = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({
          method: req.method ?? '',
          url: req.url ?? '',
          key: req.headers[RELAY_KEY],
          login: req.headers[RELAY_LOGIN],
          body: Buffer.concat(chunks).toString(),
        });
        res.writeHead(req.method === 'POST' ? 409 : 200, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(api.address() as AddressInfo).port}/`;
  });

  afterEach(() => api.close());

  it('asks with its key and the login, and gives back the answer as it came', async () => {
    // Arrange
    const relay = apiRelay({ api: base, session: 'vivo1', key: 'clave' });

    // Act
    const read = await relay({ method: 'GET', path: 'chat?before=3', body: null, login: 'ana-dev' });
    const wrote = await relay({ method: 'POST', path: 'chat/messages', body: '{"text":"Hola"}', login: 'ana-dev' });

    // Assert
    expect([read.status, wrote.status, read.type]).toEqual([200, 409, 'application/json; charset=utf-8']);
    expect(read.body).toBe('{"ok":true}');
    expect(seen).toEqual([
      { method: 'GET', url: '/api/live-relay/vivo1/chat?before=3', key: 'clave', login: 'ana-dev', body: '' },
      { method: 'POST', url: '/api/live-relay/vivo1/chat/messages', key: 'clave', login: 'ana-dev', body: '{"text":"Hola"}' },
    ]);
  });
});
