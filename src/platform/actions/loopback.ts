import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { log } from '../logger.js';
import { connectionFromRun } from './peer.js';

// The side of the actions the agent reaches (#257), on loopback: one per
// run, with a credential good for it alone. Who does what it asks is behind
// `call`: ronin itself (server.ts) or, on a runner of another machine
// (#1340), the central node.

// tone: keep, an answer to the agent.
export const ACTION_FAILED = 'la acción falló del lado de ronin; no la repitas más de una vez';

export interface ActionListing {
  name: string;
  summary: string;
  inputSchema: unknown;
}

export interface ActionAnswer {
  status: number;
  payload: unknown;
}

export interface Loopback {
  url: string;
  token: string;
  // The run's `claude`: from here on, only it and its descendants are
  // answered. Before it, nobody is.
  bind: (pid: number) => void;
  // As the agent's own call, in its turn.
  call: (name: string, raw: unknown) => Promise<ActionAnswer>;
  close: () => Promise<void>;
}

export interface LoopbackOptions {
  label: string;
  list: () => ActionListing[];
  call: (name: string, raw: unknown) => Promise<ActionAnswer>;
  // Whether a connection comes from the run: peer.ts's, replaceable in tests.
  fromRun?: (clientPort: number, serverPort: number, root: number) => boolean;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 256 * 1024) throw new Error('la entrada es demasiado grande');
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('la entrada no es JSON');
  }
}

function sameToken(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startLoopback(opts: LoopbackOptions): Promise<Loopback> {
  const token = randomBytes(24).toString('hex');
  let root: number | null = null;
  const fromRun = opts.fromRun ?? connectionFromRun;
  // One action at a time, in the order they arrive: two pushes, or a reply
  // racing the push it talks about, would otherwise interleave.
  let queue: Promise<unknown> = Promise.resolve();
  const call = (name: string, raw: unknown) => {
    const done = queue.then(() => opts.call(name, raw));
    queue = done.catch(() => {});

    return done;
  };

  const serve = async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (!sameToken((req.headers.authorization ?? '').replace(/^Bearer /, ''), token)) return send(401, { error: 'credencial inválida' });
    const { localPort, remotePort } = req.socket;
    if (root === null || !remotePort || !localPort || !fromRun(remotePort, localPort, root)) {
      log.error(`[${opts.label}] acciones: una llamada que no viene de la corrida, rechazada`);
      return send(403, { error: 'esta llamada no viene de la corrida' });
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/actions') return send(200, { actions: opts.list() });

    const match = /^\/actions\/([\w.-]+)$/.exec(url.pathname);
    if (req.method !== 'POST' || !match) return send(404, { error: 'no existe' });
    let raw: unknown;
    try {
      raw = await readJson(req);
    } catch (error) {
      return send(400, { error: (error as Error).message });
    }
    const { status, payload } = await call(match[1], raw);
    send(status, payload);
  };
  // A failure of ronin's own answers the call with an error: thrown out of
  // here, it would take down the whole run's process.
  const server: Server = createServer((req, res) => {
    serve(req, res).catch((error) => {
      log.error(`[${opts.label}] acciones: falló una llamada`, error);
      if (res.headersSent) return void res.destroy();

      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: ACTION_FAILED }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    token,
    bind: (pid) => {
      root = pid;
    },
    call,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
