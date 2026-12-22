import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:tls';
import type { BrowserContext, Page, Request, Response } from 'playwright';
import { host } from '@platform/host/host.js';
import { contextOptions, launch, runLoginStep } from './browser.js';
import { publicUrl } from './manifest.js';
import type { AppSession, AppUser, LoginStep } from './types.js';

// Whether an app about to be handed over works for whoever opens it: one
// user logs in, in a browser that sees the app as they will. The app's
// public URLs lead to its local ports, so it runs before they're published
// (and on the tailnet, where ronin can't reach its own), and nothing else
// of this machine answers: a page that calls `localhost:5001` fails here as
// it does for them.

export interface BrowserFindings {
  // Calls to an address of this machine that isn't one of the app's public
  // ones: nobody else reaches it.
  unreachable: string[];
  // What the page needed of the app and didn't get.
  failed: string[];
  // Any other call the app answered with a 5xx.
  serverErrors: string[];
  // What the page threw: context for whoever reads the rest.
  pageErrors: string[];
  // Why the user couldn't log in.
  login?: string;
}

const BUDGET_MS = 90_000;
// A dev server compiles the page on its first visit.
const STEP_TIMEOUT_MS = 40_000;
const ANSWER_MS = 8_000;
const SETTLE_MS = 4_000;
const MAX_EACH = 5;

// This machine's names and the private networks, Docker's among them:
// closed to the page, but for the app's own public addresses, which go first.
const DOCKER_NETS = Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`);
const CLOSED = ['localhost', '*.localhost', '127.*', '[::1]', '0.0.0.0', '10.*', ...DOCKER_NETS, '192.168.*', '169.254.*'];
const PRIVATE_IP = /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/;

export const resolverRules = (open: Array<{ from: string; to: number }>): string =>
  [...open.map(({ from, to }) => `MAP ${from} 127.0.0.1:${to}`), ...CLOSED.map((name) => `MAP ${name} ~NOTFOUND`)].join(', ');

// An address only this machine, its network, or a container next to the
// app's, reaches.
export function onlyHere(hostname: string): boolean {
  return PRIVATE_IP.test(hostname) || ['0.0.0.0', '[::1]'].includes(hostname) || hostname.endsWith('.localhost') || !/[.:]/.test(hostname);
}

// Without its query, which may carry a token.
const shown = (url: string) => {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
};
const call = (request: Request) => `${request.method()} ${shown(request.url())}`;
const firstLine = (error: unknown) => (error as Error).message.split('\n')[0].slice(0, 300);
const add = (list: string[], text: string) => {
  if (list.length < MAX_EACH && !list.includes(text)) list.push(text);
};
const PAGE_PARTS = ['document', 'script', 'stylesheet'];

// What goes on in the browser, sorted into findings. `submitted` says a
// form went out: the first call that isn't a GET after it is the login's,
// and how it ends is how the login does.
export class Watcher {
  readonly findings: BrowserFindings = { unreachable: [], failed: [], serverErrors: [], pageErrors: [] };
  private waiting = false;

  constructor(private readonly origins: Set<string>) {}

  submitted(): void {
    this.waiting = true;
  }

  // The page showed what only a user logged in sees: whatever call failed
  // after the form went out wasn't the login's.
  loggedIn(): void {
    this.waiting = false;
    delete this.findings.login;
  }

  get answered(): boolean {
    return !this.waiting;
  }

  request(request: Request): void {
    if (!/^https?:/.test(request.url())) return;

    const url = new URL(request.url());
    if (!this.origins.has(url.origin) && onlyHere(url.hostname)) {
      add(this.findings.unreachable, call(request));
      this.loginEnded(request);
    }
  }

  failure(request: Request): void {
    const why = request.failure()?.errorText ?? '';
    // A page that moves on cancels what it had asked for.
    if (!this.own(request) || why === 'net::ERR_ABORTED') return;

    add(this.findings.failed, `${call(request)} (${why})`);
    this.loginEnded(request, why);
  }

  response(response: Response): void {
    const request = response.request();
    if (!this.own(request)) return;

    const status = response.status();
    if (status >= 500) add(PAGE_PARTS.includes(request.resourceType()) ? this.findings.failed : this.findings.serverErrors, `${call(request)} (${status})`);
    this.loginEnded(request, status >= 400 ? `respondió ${status}` : undefined);
  }

  private own(request: Request): boolean {
    return /^https?:/.test(request.url()) && this.origins.has(new URL(request.url()).origin);
  }

  private loginEnded(request: Request, problem?: string): void {
    if (!this.waiting || ['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return;

    this.waiting = false;
    if (problem) this.findings.login ??= `${call(request)}: ${problem}`;
  }
}

const describeStep = (step: LoginStep) => {
  const [kind, target] = Object.entries(step)[0];
  return `${kind} ${target}`;
};

const until = async (done: () => boolean, ms: number) => {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
};

export async function logIn(page: Page, watcher: Watcher, url: string, steps: LoginStep[], user: AppUser): Promise<void> {
  let filled = false;
  for (const step of steps) {
    if ('fill' in step) filled = true;
    if ('click' in step && filled) watcher.submitted();
    try {
      await runLoginStep(page, url, step, user);
    } catch (error) {
      watcher.findings.login ??= `no se pudo hacer «${describeStep(step)}»: ${firstLine(error)}`;
      return;
    }
  }

  // Steps that end in a wait say it went well. One that ends in the click
  // says nothing: the call it made does.
  const last = steps.at(-1)!;
  if (filled && ('waitFor' in last || 'waitForUrl' in last)) watcher.loggedIn();
  await until(() => watcher.answered, ANSWER_MS);
  await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => {});
}

// On the tailnet the app is served over HTTPS, and here nothing has its
// certificate: a door of ours to its local port, with one of its own.
async function tlsDoors(locals: number[]): Promise<{ doors: Map<number, number>; close: () => void }> {
  const dir = await mkdtemp(join(tmpdir(), 'ronin-check-'));
  try {
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=ronin'];
    await host().exec('openssl', args, { timeout: 20_000 });
    const pair = { key: await readFile(key), cert: await readFile(cert) };

    const servers: Server[] = [];
    const doors = new Map<number, number>();
    for (const local of locals) {
      const server = createServer(pair, (socket) => {
        const app = connect(local, '127.0.0.1');
        socket.on('error', () => app.destroy());
        app.on('error', () => socket.destroy());
        socket.pipe(app).pipe(socket);
      });
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
      servers.push(server);
      doors.set(local, (server.address() as AddressInfo).port);
    }

    return { doors, close: () => servers.forEach((server) => server.close()) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function watch(context: BrowserContext, watcher: Watcher): void {
  context.on('request', (request) => watcher.request(request));
  context.on('requestfailed', (request) => watcher.failure(request));
  context.on('response', (response) => watcher.response(response));
  context.on('weberror', (error) => add(watcher.findings.pageErrors, firstLine(error.error())));
}

// `session.ctx.publicPorts` has every port the app will be published on;
// `url`, where it opens.
export async function checkInBrowser(session: Pick<AppSession, 'app' | 'ctx'>, url: string, user: AppUser): Promise<BrowserFindings> {
  const locals = Object.keys(session.ctx.publicPorts ?? {}).map(Number);
  const urls = locals.map((local) => ({ local, url: new URL(publicUrl(local, session.ctx)) }));
  const tls = urls.some((u) => u.url.protocol === 'https:') ? await tlsDoors(locals) : null;
  const watcher = new Watcher(new Set(urls.map((u) => u.url.origin)));
  let timer: NodeJS.Timeout | undefined;

  try {
    const rules = resolverRules(urls.map((u) => ({ from: `${u.url.hostname}:${u.url.port}`, to: tls?.doors.get(u.local) ?? u.local })));
    const browser = await launch([`--host-resolver-rules=${rules}`]);
    try {
      const context = await browser.newContext({ ...contextOptions(session.app.viewports.desktop), ignoreHTTPSErrors: true, serviceWorkers: 'block' });
      context.setDefaultTimeout(STEP_TIMEOUT_MS);
      watch(context, watcher);
      const page = await context.newPage();
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          watcher.findings.login ??= `no terminó en ${BUDGET_MS / 1000} segundos`;
          resolve();
        }, BUDGET_MS);
      });
      await Promise.race([logIn(page, watcher, url, session.app.login, user), late]);

      return structuredClone(watcher.findings);
    } finally {
      await browser.close();
    }
  } finally {
    clearTimeout(timer);
    tls?.close();
  }
}
