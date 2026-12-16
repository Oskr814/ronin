import { DEMO_ACCOUNTS } from './ronin.js';
import { SeedError, type DemoSeed } from './world.js';

// The demo's flows (#1018), with ronin up: what someone does in the
// dashboard the first minutes, through its API as demo-admin. Connects their
// GitHub account with ana's token (to act as a person), delegates an issue,
// comments on another, starts a spec on a third, has demo-lectura ask for
// a new password (the demo's first email, in its mailbox) and waits until
// the delegated one has its pull request open.
//
// The session's cookie is __Host- and Secure: a browser only keeps it over
// https, but the server reads it from any request. Here it's taken from
// Set-Cookie and sent back by hand, over the demo's http://localhost.

const SESSION = '__Host-ronin_session';
const REQUEST_MS = 30_000;
const WAIT_MS = 5 * 60_000;

const COMMENT = 'Esto pasa también con dos productos de 0,10. ¿Se puede redondear a dos decimales al mostrar el total?';
const SPEC = 'El descuento lo define cada producto. Hay que ver si se suma con el del cliente.';

// An item of GET /api/snapshot, as buildItems makes it (apps/api/dashboard/
// items/list.ts): an issue's id is `<repo>#<n>` before and after it's
// delegated (workItemId, domains/model/keys.ts), and the pull request that
// moves it is `pr`, a PrView.
interface Item {
  id: string;
  repo: string;
  kind: string;
  number?: number;
  title: string;
  pr?: { number: number };
}

export interface FlowsOptions {
  dashboardUrl: string;
  seed: DemoSeed;
  log?: (line: string) => void;
  pollMs?: number;
  timeoutMs?: number;
}

export async function runFlows(opts: FlowsOptions): Promise<void> {
  const base = opts.dashboardUrl.replace(/\/+$/, '');
  const log = opts.log ?? ((line: string) => console.log(line));
  const wait = { pollMs: opts.pollMs ?? 3_000, timeoutMs: opts.timeoutMs ?? WAIT_MS };
  const [admin, reader] = DEMO_ACCOUNTS;
  const ana = opts.seed.people.find((p) => p.login === 'ana');
  if (!ana) throw new SeedError('ana no está entre las personas de demo/seed.json: su cuenta de GitHub es la que se conecta.');

  log(`Entrar al tablero como ${admin.login}…`);
  const cookie = await login(base, admin.email, admin.password);
  const api = (what: string, path: string, body?: unknown) => request(base, cookie, what, path, body);

  log(`Conectar la cuenta de GitHub de ${ana.login}…`);
  await api('conectar la cuenta de GitHub', '/api/settings/my-accounts/github', { token: ana.token });

  log('Esperar a que el tablero muestre los issues…');
  const items = await until(wait, 'el tablero no mostró los issues de demo/seed.json', async () => {
    const listed = await snapshot(api);
    const found = (['delegate', 'comment', 'spec'] as const).map((then) => itemOf(listed, opts.seed, then));

    return found.every(Boolean) ? (found as Item[]) : null;
  });
  const [delegated, commented, spec] = items as [Item, Item, Item];
  const enc = (item: Item) => encodeURIComponent(item.id);

  log(`Delegar «${delegated.title}» a ronin…`);
  await api(`delegar «${delegated.title}»`, `/api/items/${enc(delegated)}/actions`, { action: 'assign' });

  log(`Comentar «${commented.title}»…`);
  await api(`comentar «${commented.title}»`, `/api/items/${enc(commented)}/comment`, { on: 'issue', text: COMMENT });

  log(`Empezar el spec de «${spec.title}»…`);
  await api(`empezar el spec de «${spec.title}»`, '/api/spec', { item: spec.id, text: SPEC });

  log(`Pedir un enlace para cambiar la contraseña de ${reader.login}…`);
  await send(base, `pedir el enlace de ${reader.login}`, '/api/auth/forgot', { method: 'POST', body: { email: reader.email } });

  log(`Esperar el pull request de «${delegated.title}» (hasta ${Math.round(wait.timeoutMs / 60_000)} min)…`);
  await until(wait, `«${delegated.title}» no tuvo su pull request a tiempo`, async () => {
    const now = (await snapshot(api)).find((i) => i.id === delegated.id);

    return now?.pr?.number ? now : null;
  });
  log('La demo está lista');
}

async function login(base: string, email: string, password: string): Promise<string> {
  const res = await send(base, 'entrar al tablero', '/api/auth/login', { method: 'POST', body: { email, password } });
  const session = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION}=`));
  if (!session) throw new SeedError('No se pudo entrar al tablero: la respuesta no trajo la cookie de la sesión.');

  return session.split(';')[0]!;
}

async function request(base: string, cookie: string, what: string, path: string, body?: unknown): Promise<unknown> {
  const res = await send(base, what, path, { method: body === undefined ? 'GET' : 'POST', body, cookie });

  return res.json().catch(() => null);
}

async function send(base: string, what: string, path: string, opts: { method: string; body?: unknown; cookie?: string }): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: opts.method,
      headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.cookie ? { cookie: opts.cookie } : {}) },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(REQUEST_MS),
    });
  } catch (error) {
    throw new SeedError(`No se pudo ${what}: el tablero no respondió (${(error as Error).message}).`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const said = (() => {
      try {
        return (JSON.parse(text) as { error?: string }).error ?? text;
      } catch {
        return text;
      }
    })();
    throw new SeedError(`No se pudo ${what}: el tablero respondió ${res.status}${said ? ` (${said})` : ''}.`);
  }

  return res;
}

async function snapshot(api: (what: string, path: string) => Promise<unknown>): Promise<Item[]> {
  const got = (await api('leer el tablero', '/api/snapshot')) as { items?: Item[] } | null;

  return got?.items ?? [];
}

// The seed's issue that `then` goes on, as the dashboard lists it.
function itemOf(items: Item[], seed: DemoSeed, then: string): Item | undefined {
  const issue = seed.issues.find((i) => i.then === then);

  return issue && items.find((i) => i.repo === seed.repo.fullName && i.kind === 'issue' && i.title === issue.title);
}

// Asks until there's an answer, or says `late` once the time is up.
async function until<T>(wait: { pollMs: number; timeoutMs: number }, late: string, check: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + wait.timeoutMs;

  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() >= deadline) throw new SeedError(`Se acabó el tiempo: ${late}.`);

    await new Promise((resolve) => setTimeout(resolve, wait.pollMs));
  }
}
