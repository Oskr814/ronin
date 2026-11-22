// `pnpm perf --fixed`: the dashboard's build against an API made up here
// (#504), so it can be measured anywhere, the CI included, the same way
// every time: no server of ronin, no GitHub, no data of anyone. The build
// is served as the server serves it (apps/api/http/static.ts: compressed,
// with its cache headers), and every /api/ request is answered from
// FIXTURES, in the page.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Route } from 'playwright';
import { serveStatic, staticAsk, WEB_ROOT } from '@apps/api/http/static.js';

const REPO = 'acme/tienda';
const NOW = new Date().toISOString();
export const ISSUE = { ref: `${REPO}#9`, title: 'El total no suma el envío' };
export const PR = `${REPO}#14`;
const id = (n: number) => `${REPO}#${n}`;

// The sidebar: the issue it opens, and some more, as a team's.
const TITLES = [
  'Filtrar pedidos por fecha',
  'El buscador ignora las tildes',
  'Exportar el reporte del mes',
  'Avisar cuando falta stock',
  'Ordenar clientes por nombre',
];
const items = [
  {
    id: id(9),
    repo: REPO,
    number: 9,
    kind: 'issue',
    title: ISSUE.title,
    url: `https://github.com/${REPO}/issues/9`,
    github: 'open',
    status: 'blocked',
    runs: 0,
    slices: [{ index: 0, title: `Fix — ${ISSUE.title}`, prNumber: null, status: 'pending' }],
    listed: true,
  },
  ...Array.from({ length: 40 }, (_, i) => ({
    id: id(100 + i),
    repo: REPO,
    number: 100 + i,
    kind: 'issue',
    title: `${TITLES[i % TITLES.length]} (${i + 1})`,
    url: `https://github.com/${REPO}/issues/${100 + i}`,
    github: 'open',
    status: i % 3 ? 'waiting' : 'done',
    runs: i % 4,
    slices: [],
    listed: true,
  })),
];

const snapshot = {
  me: 'ana-dev',
  access: { admin: false, repos: [{ repo: REPO, permission: 'admin', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }] },
  ronin: 'ronin-bot',
  portalAdmin: false,
  pedidos: [],
  pedidosTotal: 0,
  reunionesPorRevisar: 0,
  repos: [REPO],
  runner: { slots: { used: 0, limit: 3, repos: [{ repo: REPO, used: 0, limit: 3 }] }, queue: [], tick: { slow: [] }, host: null },
  usage: [],
  quotas: [],
  quotaWaits: [],
  items,
  despliegues: false,
  exploraciones: [],
  previews: [],
  github: [{ repo: REPO, fetchedAt: NOW }],
  apps: { [REPO]: ['web'] },
  linear: [],
};

const week = Array.from({ length: 7 }, (_, i) => ({
  day: new Date(Date.now() - (6 - i) * 86_400_000).toISOString().slice(0, 10),
  runs: 0,
  ok: 0,
  finished: 0,
  medianMs: null,
  costUsd: 0,
}));
const today = {
  from: NOW,
  to: NOW,
  timeline: [],
  today: { runs: 0, finished: 0, ok: 0, failed: 0, usageLimit: 0, medianMs: null, p90Ms: null, costUsd: 0 },
  yesterday: { runs: 0, ok: 0, finished: 0, costUsd: 0 },
  week,
};

const issueDetail = {
  ref: { kind: 'issue', number: 9 },
  ronin: 'ronin-bot',
  fetchedAt: NOW,
  issue: {
    number: 9,
    title: ISSUE.title,
    createdAt: NOW,
    url: `https://github.com/${REPO}/issues/9`,
    state: 'OPEN',
    // tone: keep, the slices' checklist as ronin writes it on GitHub (checklist.ts).
    body: 'En el carrito, el total no suma el costo de envío cuando se elige *Envío a domicilio*.\n\n## Slices\n\n- [ ] Slice 1: Fix — El total no suma el envío — PR: _pending_\n',
    author: 'ana-dev',
    labels: ['ronin', 'ronin:blocked'],
    comments: [
      {
        author: 'ronin-bot',
        body: '¿El envío gratis desde cierto monto también cuenta, o siempre se cobra?',
        createdAt: NOW,
        url: `https://github.com/${REPO}/issues/9#issuecomment-1`,
      },
    ],
  },
  exploration: false,
  actions: [],
  pedido: null,
};

// 300 new files of 58 lines each: the big PR of the toy repo, made up.
const FILES = 300;
const LINES = 58;
const pad = (n: number) => String(n).padStart(3, '0');
const files = Array.from({ length: FILES }, (_, i) => {
  const lines = Array.from({ length: LINES }, (_, l) =>
    l === 0 ? `+// Producto ${pad(i + 1)} del catálogo` : `+export const campo${l} = { id: ${i * LINES + l}, nombre: 'campo ${l}', visible: ${l % 2 === 0} };`,
  );
  return {
    path: `src/catalogo/producto-${pad(i + 1)}.ts`,
    status: 'added',
    additions: LINES,
    deletions: 0,
    patch: `@@ -0,0 +1,${LINES} @@\n${lines.join('\n')}`,
  };
});
const prDetail = {
  ref: { kind: 'pr', number: 14 },
  ronin: 'ronin-bot',
  fetchedAt: NOW,
  pr: {
    number: 14,
    title: 'El catálogo de productos, completo',
    createdAt: NOW,
    url: `https://github.com/${REPO}/pull/14`,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'feat/catalogo',
    reviews: [],
    decisions: [],
    reviewDecision: '',
    threads: [],
    files: files.map((f) => f.path),
    body: 'Suma los 300 productos del catálogo.',
    author: 'otra-dev',
    labels: [],
    comments: [],
  },
  exploration: false,
  actions: [],
  pedido: null,
};
const prFiles = { pr: 14, fetchedAt: NOW, prId: 'PR_14', author: 'otra-dev', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), files, threads: [] };

// What the page asks for along `pnpm perf`'s way, by method and path.
const FIXTURES: Record<string, unknown> = {
  'GET /api/auth/me': { login: 'ana-dev' },
  'GET /api/snapshot': snapshot,
  'GET /api/today': today,
  [`GET /api/items/${encodeURIComponent(id(9))}`]: { id: id(9), runs: [], commands: [] },
  [`GET /api/items/${encodeURIComponent(id(9))}/detail`]: issueDetail,
  [`GET /api/items/${encodeURIComponent(id(14))}`]: { id: id(14), runs: [], commands: [] },
  [`GET /api/items/${encodeURIComponent(id(14))}/detail`]: prDetail,
  [`GET /api/items/${encodeURIComponent(id(14))}/files`]: prFiles,
  [`GET /api/items/${encodeURIComponent(id(14))}/files/mine`]: { viewed: [], review: null },
  [`GET /api/items/${encodeURIComponent(id(14))}/files/presentation`]: { headSha: prFiles.headSha, presentation: null, questions: [], reviewed: [] },
};

// Anything else: said once, so a new request of the page shows up here.
const unknown = new Set<string>();

async function answer(route: Route): Promise<void> {
  const request = route.request();
  const key = `${request.method()} ${new URL(request.url()).pathname}`;
  if (key in FIXTURES) return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(FIXTURES[key]) });
  // A POST (the clicks' timings), and the live events: a 204 tells the
  // browser's EventSource not to come back.
  if (request.method() !== 'GET' || key === 'GET /api/events') return route.fulfill({ status: 204 });
  if (!unknown.has(key)) {
    unknown.add(key);
    console.error(`  (perf --fixed: sin datos para ${key})`);
  }
  return route.fulfill({ status: 404, contentType: 'application/json; charset=utf-8', body: '{"error":"no existe"}' });
}

// The build (`root`: another one, to compare), served on a free port.
export async function serveFixed(root = WEB_ROOT): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => void serveStatic(new URL(req.url ?? '/', 'http://localhost').pathname, res, root, staticAsk(req)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://ronin.localhost:${(server.address() as AddressInfo).port}`, server };
}

// The API, answered in every page of `context`.
export const fakeApi = (context: BrowserContext) => context.route('**/api/**', answer);
