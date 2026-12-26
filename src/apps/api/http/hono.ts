import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpBindings } from '@hono/node-server';
import type { Hono } from 'hono';
import { acceptedEncoding, compress, compressible, MIN_COMPRESS_BYTES, varyOnEncoding } from '@platform/http/compress.js';
import { BodyRefusedError, readCapped, REFUSED_HEADERS } from '@platform/http/read-body.js';

// The API moved to Hono a group at a time (#235, stage 6), mounted inside
// the Node handlers of both listeners. What the route groups share is in
// platform/http/middleware.ts; the dashboard's session and access, in
// domains/access/http.ts.

// The most any route takes: the files of a message (dashboard/form.ts), with
// room to spare. Each route has its own limit, but only after the body was
// read here.
const MAX_BODY = 52 * 1024 * 1024;

// A Hono app answering one Node request, with `extra` next to it in c.env
// (the dashboard's session and access). Plain writeHead and end, which is
// all the dashboard's handlers (and their tests' stand-ins) need.
export async function answer<E extends object>(
  app: Hono<{ Bindings: HttpBindings & E }>,
  req: IncomingMessage,
  res: ServerResponse,
  extra: E,
  maxBody = MAX_BODY,
): Promise<void> {
  const method = req.method ?? 'GET';
  let sent: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      sent = await readCapped(req, { max: maxBody });
    } catch (error) {
      if (!(error instanceof BodyRefusedError)) throw error;
      res
        .writeHead(error.status, { 'Content-Type': 'application/json; charset=utf-8', ...REFUSED_HEADERS })
        .end(JSON.stringify({ error: 'Lo que se envió pesa demasiado.' }));
      return;
    }
  }

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(name, value);
    else if (Array.isArray(value)) for (const v of value) headers.append(name, v);
  }
  const request = new Request(`http://localhost${req.url ?? '/'}`, { method, headers, ...(sent?.length ? { body: new Uint8Array(sent) } : {}) });
  const response = await app.fetch(request, { incoming: req, outgoing: res, ...extra });
  const out: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') out[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) out['set-cookie'] = cookies;
  // A stream of events (a run as it happens) goes out as it comes, until it
  // ends or the person leaves; anything else, whole.
  if (response.body && (response.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    res.writeHead(response.status, out);
    const reader = response.body.getReader();
    req.on('close', () => void reader.cancel().catch(() => {}));
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) break;
      res.write(value);
    }
    res.end();
    return;
  }
  // Compressed when it's worth it and the browser takes it (#504): a
  // snapshot every few seconds, a big PR's files.
  const body = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get('content-type') ?? '';
  if (!compressible(type)) {
    res.writeHead(response.status, out).end(body);
    return;
  }
  out.vary = varyOnEncoding(out.vary);
  const encoding = body.length >= MIN_COMPRESS_BYTES && !out['content-encoding'] ? acceptedEncoding(req.headers['accept-encoding']) : null;
  if (!encoding) {
    res.writeHead(response.status, out).end(body);
    return;
  }
  delete out['content-length'];
  out['content-encoding'] = encoding;
  res.writeHead(response.status, out).end(await compress(body, encoding));
}
