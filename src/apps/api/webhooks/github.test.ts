import { createHmac } from 'node:crypto';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { handleGithubWebhook } from './github.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const SECRET = 'secreto-de-prueba';
const MB = 1024 * 1024;
let server: Server;
let port: number;

beforeAll(async () => {
  Object.assign(config, { webhookSecret: SECRET });
  server = createServer((req, res) => void handleGithubWebhook(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const sign = (body: string) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;

// Sends `body` and, without `end`, leaves the request open: an answer then
// means the server didn't wait for the rest.
function deliver(headers: Record<string, string>, body = '', end = true): Promise<{ status?: number; connection?: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', method: 'POST', headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, connection: res.headers.connection });
      if (!end) req.destroy();
    });
    req.on('error', reject);
    req.flushHeaders();
    if (body) req.write(body);
    if (end) req.end();
  });
}

describe('handleGithubWebhook', () => {
  it('takes a signed delivery, and refuses one signed with something else', async () => {
    const body = JSON.stringify({ zen: 'x' });
    const headers = { 'X-GitHub-Event': 'ping' };

    expect((await deliver({ ...headers, 'X-Hub-Signature-256': sign(body) }, body)).status).toBe(202);
    expect((await deliver({ ...headers, 'X-Hub-Signature-256': sign('otro') }, body)).status).toBe(401);
  });

  it('answers without waiting for the body when there is no signature to check', async () => {
    expect(await deliver({ 'Content-Length': String(MB) }, 'a', false)).toEqual({ status: 401, connection: 'close' });
    expect((await deliver({ 'Content-Length': String(MB), 'X-Hub-Signature-256': 'sha256=x' }, 'a', false)).status).toBe(401);
  });

  it("answers without waiting for a body over GitHub's maximum", async () => {
    const headers = { 'Content-Length': String(26 * MB), 'X-Hub-Signature-256': sign('') };

    expect(await deliver(headers, 'a', false)).toEqual({ status: 413, connection: 'close' });
  });
});
