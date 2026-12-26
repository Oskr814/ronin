import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { brotliDecompressSync } from 'node:zlib';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { answer } from './hono.js';

const big = { items: Array.from({ length: 100 }, (_, i) => ({ id: i, title: 'El total no suma el envío' })) };
const app = new Hono()
  .get('/big', (c) => c.json(big))
  .get('/small', (c) => c.json({ ok: true }))
  .get('/events', (c) => streamSSE(c, async (stream) => stream.writeSSE({ data: JSON.stringify(big) })));

async function call(path: string, acceptEncoding?: string) {
  const req = { method: 'GET', url: path, headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {}, on: () => {} } as unknown as IncomingMessage;
  const out = { status: 0, headers: {} as Record<string, unknown>, chunks: [] as Buffer[] };
  const res = {
    writeHead(status: number, headers: Record<string, unknown>) {
      out.status = status;
      out.headers = headers;
      return res;
    },
    write(chunk: Uint8Array) {
      out.chunks.push(Buffer.from(chunk));
    },
    end(body?: Buffer) {
      if (body) out.chunks.push(body);
      return res;
    },
  };
  await answer(app as never, req, res as never, {});
  return { ...out, body: Buffer.concat(out.chunks) };
}

// #504: a snapshot every few seconds, a big PR's files, went out whole.
describe('answer', () => {
  it('compresses a JSON worth it when the browser takes it', async () => {
    const response = await call('/big', 'gzip, deflate, br');

    expect(response.headers['content-encoding']).toBe('br');
    expect(response.headers.vary).toBe('Accept-Encoding');
    expect(JSON.parse(brotliDecompressSync(response.body).toString())).toEqual(big);
  });

  it('sends it whole to a browser that takes none, and a small one always', async () => {
    const [plain, small] = await Promise.all([call('/big'), call('/small', 'br')]);

    expect(JSON.parse(plain.body.toString())).toEqual(big);
    expect(small.body.toString()).toBe('{"ok":true}');
    expect([plain.headers['content-encoding'], small.headers['content-encoding']]).toEqual([undefined, undefined]);
  });

  it('leaves a stream of events alone, as it comes', async () => {
    const response = await call('/events', 'br');

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toContain('El total no suma');
  });

  it('refuses a body over the limit before any route sees it', async () => {
    const seen = vi.fn();
    const post = new Hono().post('/', (c) => {
      seen();
      return c.json({ ok: true });
    });
    const send = async (size: number) => {
      const req = {
        method: 'POST',
        url: '/',
        headers: {},
        async *[Symbol.asyncIterator]() {
          yield Buffer.alloc(size);
        },
      } as unknown as IncomingMessage;
      const res = { status: 0, writeHead: (status: number) => ((res.status = status), res), end: () => res };
      await answer(post as never, req, res as never, {}, 10);

      return res.status;
    };

    expect([await send(11), seen.mock.calls.length]).toEqual([413, 0]);
    expect([await send(10), seen.mock.calls.length]).toEqual([200, 1]);
  });
});
