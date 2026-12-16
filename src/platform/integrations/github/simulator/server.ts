import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { operationOf } from '../client.js';
import { handleAdmin } from './admin.js';
import { handleGit } from './git-http.js';
import { graphqlOperation } from './graphql.js';
import { matchRoute, type RestResult } from './rest.js';
import { handleWeb } from './web.js';
// Their routes and operations join rest.ts's and graphql.ts's.
import './rest-code.js';
import './rest-extras.js';
import './graphql-code.js';
import './graphql-extras.js';
import { GithubSimulator, SimGraphqlError, SimHttpError, SimPartial, type SimFault, type SimUser, type SimulatorOptions } from './state.js';

// The simulated GitHub over real HTTP (#501, S3 step 1): the adapters'
// client talks to it as it would to api.github.com, with its headers,
// statuses, rate limit and failures. On 127.0.0.1 and a free port, for tests.
//
//   const gh = await startGithubSimulator();
//   const { token } = gh.sim.addUser('ana');
//   gh.sim.addRepo('northwind/shoppingcart');
//   new GithubClient({ token, baseUrl: gh.url });
//   …
//   await gh.stop();

export interface RunningSimulator {
  sim: GithubSimulator;
  // The REST root; GraphQL is at `${url}/graphql`.
  url: string;
  stop(): Promise<void>;
}

const DOCS = 'https://docs.github.com/rest';

// host and port: where it listens; 127.0.0.1 and a free port by default.
// admin: the seeding API under /_sim/ (admin.ts); only the CLI turns it on.
export async function startGithubSimulator(
  opts: SimulatorOptions & { sim?: GithubSimulator; host?: string; port?: number; admin?: boolean } = {},
): Promise<RunningSimulator> {
  const sim = opts.sim ?? new GithubSimulator(opts);
  const usage = new Map<string, { used: number; resetAt: number }>();
  const host = opts.host ?? '127.0.0.1';
  let api = '';

  const server = createServer((req, res) => {
    // Git's packs are binary: they go to git http-backend as they come.
    if (req.url?.startsWith('/git/')) {
      handleGit(req, res, sim);
      return;
    }

    // The seeding API: without admin, it doesn't exist.
    if (req.url?.startsWith('/_sim/')) {
      if (!opts.admin) {
        req.resume();
        send(res, 404, { message: 'Not Found', documentation_url: DOCS });
        return;
      }

      void readBody(req).then((raw) => handleAdmin(sim, req, res, raw));
      return;
    }

    // The pages a browser opens: no token, and never over the REST routes.
    if (handleWeb(sim, req, res)) {
      req.resume();
      return;
    }

    void readBody(req).then((raw) => handle(sim, usage, api, req, res, raw));
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, host, resolve));
  api = `http://${urlHost(host)}:${(server.address() as AddressInfo).port}`;

  return {
    sim,
    url: api,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// The address to reach it at: on every interface, through 127.0.0.1.
function urlHost(host: string): string {
  if (host === '0.0.0.0' || host === '::') return '127.0.0.1';

  return host.includes(':') ? `[${host}]` : host;
}

// A weak ETag of what a GET answers, like GitHub's: the same body, the same tag.
function etagOf(body: unknown): string {
  return `W/"${createHash('sha1')
    .update(JSON.stringify(body ?? null))
    .digest('hex')}"`;
}

function tryRoute<T>(run: () => T): T | null {
  try {
    return run();
  } catch {
    return null;
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (raw += chunk));
    req.on('end', () => resolve(raw));
  });
}

function handle(
  sim: GithubSimulator,
  usage: Map<string, { used: number; resetAt: number }>,
  api: string,
  req: IncomingMessage,
  res: ServerResponse,
  raw: string,
): void {
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', api);
  const isGraphql = url.pathname === '/graphql';
  const body = parseJson(raw);
  const viewer = sim.userOfToken(/^(?:Bearer|token)\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null);
  const operation = isGraphql ? operationOf(String(body.query ?? '')) : undefined;

  sim.requests.push({ method, path: `${url.pathname}${url.search}`, login: viewer?.login ?? null, ...(operation ? { operation } : {}) });

  const fault = sim.takeFault(method, url.pathname);
  if (fault?.kind === 'hang') return;
  if (fault?.kind === 'drop') {
    req.socket.destroy();
    return;
  }

  if (!viewer) {
    send(res, 401, { message: req.headers.authorization ? 'Bad credentials' : 'Requires authentication', documentation_url: DOCS });
    return;
  }

  // What's left of each limit, without spending any, like GitHub's.
  if (method === 'GET' && url.pathname === '/rate_limit' && !fault) {
    const core = rateLimitHeaders(sim, usage, viewer, 'core', false);
    const graphql = rateLimitHeaders(sim, usage, viewer, 'graphql', false);

    send(res, 200, { resources: { core: core.body, graphql: graphql.body }, rate: core.body }, core.headers);
    return;
  }

  // A GET asked only if it changed (If-None-Match): GitHub answers 304
  // without counting it against the limit.
  const asked = req.headers['if-none-match'];
  if (method === 'GET' && !isGraphql && !fault && asked) {
    const route = matchRoute(method, url.pathname);
    const result = route
      ? tryRoute(() => route.handler({ sim, viewer, params: route.params, query: url.searchParams, body, api, accept: req.headers.accept ?? '' }))
      : null;
    if (result && (result.status ?? 200) === 200 && etagOf(result.body) === asked) {
      res.writeHead(304, { ...rateLimitHeaders(sim, usage, viewer, 'core', false).headers, etag: asked }).end();
      return;
    }
  }

  const limit = rateLimitHeaders(sim, usage, viewer, isGraphql ? 'graphql' : 'core');
  if (fault || limit.exhausted) {
    sendFault(res, fault ?? { kind: 'rate_limit' }, isGraphql, viewer, limit);
    return;
  }

  if (isGraphql) {
    sendGraphql(sim, viewer, res, body, operation!, limit.headers);
    return;
  }

  const route = matchRoute(method, url.pathname);
  if (!route) {
    send(res, 404, { message: 'Not Found', documentation_url: DOCS }, limit.headers);
    return;
  }

  try {
    const result = route.handler({ sim, viewer, params: route.params, query: url.searchParams, body, api, accept: req.headers.accept ?? '' });
    const link = result.page ? linkOf(api, url, result.page) : null;

    const etag: Record<string, string> = method === 'GET' && (result.status ?? 200) === 200 ? { etag: etagOf(result.body) } : {};
    const headers = { ...limit.headers, ...(link ? { link } : {}), ...etag };

    if (result.contentType) {
      res.writeHead(result.status ?? 200, { ...headers, 'content-type': result.contentType });
      res.end(result.body as string | Buffer);
      return;
    }

    send(res, result.status ?? 200, result.body, headers);
  } catch (error) {
    sendError(res, error, limit.headers);
  }
}

function sendGraphql(
  sim: GithubSimulator,
  viewer: SimUser,
  res: ServerResponse,
  body: Record<string, unknown>,
  operation: string,
  headers: Record<string, string>,
): void {
  const run = graphqlOperation(operation);
  if (!run) {
    send(res, 200, { errors: [{ message: `simulador: no hay una operación GraphQL ${operation}` }] }, headers);
    return;
  }

  try {
    const variables = (body.variables ?? {}) as Record<string, unknown>;
    const result = run({ sim, viewer, variables, query: String(body.query ?? '') });

    if (result instanceof SimPartial) {
      const errors = result.errors.map((e) => ({ type: e.type, message: e.message, ...(e.path ? { path: e.path } : {}) }));
      send(res, 200, { data: result.data, ...(errors.length ? { errors } : {}) }, headers);
      return;
    }

    send(res, 200, { data: result }, headers);
  } catch (error) {
    if (error instanceof SimGraphqlError) {
      send(res, 200, { data: null, errors: [{ type: error.type, message: error.message, ...(error.path ? { path: error.path } : {}) }] }, headers);
      return;
    }

    sendError(res, error, headers);
  }
}

// The hour's limit per token and resource, as GitHub tells it in each answer.
function rateLimitHeaders(
  sim: GithubSimulator,
  usage: Map<string, { used: number; resetAt: number }>,
  viewer: SimUser,
  resource: 'core' | 'graphql',
  spend = true,
) {
  const now = Math.floor(sim.now().getTime() / 1000);
  const key = `${viewer.login}:${resource}`;
  let entry = usage.get(key);

  if (!entry || now >= entry.resetAt) {
    entry = { used: 0, resetAt: now + 3600 };
    usage.set(key, entry);
  }

  const exhausted = entry.used >= sim.rateLimit;
  if (!exhausted && spend) entry.used += 1;

  return {
    exhausted,
    resetAt: entry.resetAt,
    body: { limit: sim.rateLimit, used: entry.used, remaining: sim.rateLimit - entry.used, reset: entry.resetAt },
    headers: {
      'x-ratelimit-limit': String(sim.rateLimit),
      'x-ratelimit-remaining': String(sim.rateLimit - entry.used),
      'x-ratelimit-used': String(entry.used),
      'x-ratelimit-reset': String(entry.resetAt),
      'x-ratelimit-resource': resource,
    },
  };
}

function sendFault(
  res: ServerResponse,
  fault: Exclude<SimFault, { kind: 'hang' | 'drop' }>,
  isGraphql: boolean,
  viewer: SimUser,
  limit: { resetAt: number; headers: Record<string, string> },
): void {
  const { headers } = limit;

  if (fault.kind === 'rate_limit') {
    // Without its own reset, the hour's window's.
    const reset = String(fault.resetAt ? Math.floor(fault.resetAt.getTime() / 1000) : limit.resetAt);
    const limited = { ...headers, 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset };

    // GraphQL's primary limit answers 200, with RATE_LIMITED among its errors.
    if (isGraphql) send(res, 200, { errors: [{ type: 'RATE_LIMITED', message: `API rate limit already exceeded for user ID ${viewer.id}.` }] }, limited);
    else send(res, 403, { message: `API rate limit exceeded for user ID ${viewer.id}.`, documentation_url: DOCS }, limited);
    return;
  }

  if (fault.kind === 'secondary_rate_limit') {
    const message = 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
    send(
      res,
      403,
      { message, documentation_url: DOCS },
      { ...headers, ...(fault.retryAfter !== undefined ? { 'retry-after': String(fault.retryAfter) } : {}) },
    );
    return;
  }

  send(res, fault.status, { message: fault.message ?? 'Server Error' }, { ...headers, ...fault.headers });
}

function sendError(res: ServerResponse, error: unknown, headers: Record<string, string>): void {
  if (error instanceof SimHttpError) {
    send(
      res,
      error.status,
      { message: error.message, ...(error.errors ? { errors: error.errors } : {}), documentation_url: DOCS, status: String(error.status) },
      { ...headers, ...error.headers },
    );
    return;
  }

  // A bug in the simulator: loud, as a 500 with what broke.
  send(res, 500, { message: `simulador: ${error instanceof Error ? error.message : String(error)}` }, headers);
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

function parseJson(raw: string): Record<string, unknown> {
  if (!raw) return {};

  try {
    const parsed: unknown = JSON.parse(raw);

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// GitHub's Link header: next and last (prev and first from the second page).
function linkOf(api: string, url: URL, page: NonNullable<RestResult['page']>): string | null {
  const last = Math.max(Math.ceil(page.total / page.perPage), 1);
  const at = (n: number) => {
    const target = new URL(`${url.pathname}${url.search}`, api);
    target.searchParams.set('page', String(n));

    return target.toString();
  };
  const links = [
    ...(page.page > 1 ? [`<${at(page.page - 1)}>; rel="prev"`, `<${at(1)}>; rel="first"`] : []),
    ...(page.page < last ? [`<${at(page.page + 1)}>; rel="next"`, `<${at(last)}>; rel="last"`] : []),
  ];

  return links.length > 0 ? links.join(', ') : null;
}
