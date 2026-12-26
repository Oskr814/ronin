// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Invented data: two repos, an issue ronin works on, one that waits on a
// person, a PR of ronin's waiting on a decision, a queue and Linear.
const NOW = Date.parse('2026-10-21T15:00:00Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const run = (runId: string, state: string, minAgo: number) => ({
  runId,
  repo: 'acme/tienda',
  taskType: 'fix-issue',
  label: 'fix-issue',
  account: 'cuenta-a',
  worktree: `/w/${runId}`,
  startedAt: iso(minAgo),
  state,
  steps: 3,
});
const ITEMS = [
  {
    id: 'acme/tienda#1',
    repo: 'acme/tienda',
    number: 1,
    kind: 'issue',
    title: 'El total no suma el envío',
    status: 'running',
    github: 'open',
    runs: 1,
    listed: true,
    lastRun: run('r1', 'running', 3),
  },
  {
    id: 'acme/tienda#2',
    repo: 'acme/tienda',
    number: 2,
    kind: 'issue',
    title: 'Cobrar en cuotas',
    status: 'blocked',
    github: 'open',
    runs: 1,
    listed: true,
    block: { at: iso(60), reason: 'Necesito saber cuántas cuotas' },
    lastRun: run('r2', 'ok', 70),
    linear: {
      id: 'TND-2',
      url: 'https://linear.app/acme/issue/TND-2',
      state: { name: 'Bloqueado' },
      project: { id: 'p1', name: 'Pagos' },
      cycle: { name: '', number: 7, current: true },
    },
  },
  {
    id: 'acme/web#3',
    repo: 'acme/web',
    number: 3,
    kind: 'issue',
    title: 'El menú no cierra',
    status: 'waiting',
    github: 'open',
    runs: 0,
    listed: true,
    pr: { number: 4, author: 'ronin-bot', isDraft: false, reviewDecision: 'REVIEW_REQUIRED', checks: [] },
  },
];
const SNAP = {
  me: 'ana-dev',
  access: { admin: true, repos: [] },
  ronin: 'ronin-bot',
  portalAdmin: true,
  pedidos: [],
  pedidosTotal: 0,
  reunionesPorRevisar: 0,
  repos: ['acme/tienda', 'acme/web'],
  runner: {
    slots: { used: 1, limit: 4, repos: [] },
    queue: [
      { label: 'tick', since: iso(1) },
      { label: 'fix-issue', repo: 'acme/web', since: iso(2) },
    ],
    tick: { slow: [] },
    host: null,
  },
  usage: [],
  items: ITEMS,
  despliegues: true,
  metrics: true,
  exploraciones: [{ repo: 'acme/web', app: 'backoffice', pr: null, running: null }],
  previews: [],
  github: [
    { repo: 'acme/tienda', fetchedAt: iso(1) },
    { repo: 'acme/web', fetchedAt: iso(1) },
  ],
  apps: { 'acme/tienda': ['tienda'], 'acme/web': [] },
  linear: [
    {
      repo: 'acme/tienda',
      fetchedAt: iso(1),
      cycle: { team: 'TND', number: 7, startsAt: iso(5000), endsAt: iso(-5000) },
      planning: { projects: [{ id: 'p1', name: 'Pagos' }], cycles: [{ id: 'c7', number: 7, current: true, startsAt: iso(5000), endsAt: iso(-5000) }] },
    },
  ],
};

const ASKER = {
  name: 'Laura',
  email: 'persona@gmail.com',
  apps: [],
  today: { used: 0, limit: 5, priorityUsed: 0, priorityLimit: 1 },
  mails: { answer: true, updates: true, deployed: true },
  updates: 0,
};

let snap: Record<string, unknown>;
let follows: unknown[] = [];
let me: Record<string, unknown> = {};
const gets: string[] = [];
const posts: Array<{ path: string; body: string | undefined }> = [];
// Vite transforms the whole dashboard on its first import, which takes as long
// as the machine is busy. Here, so it doesn't count in the first test's limit.
beforeAll(async () => {
  await import('./Shell.js');
}, 60_000);
beforeEach(() => {
  vi.resetModules();
  snap = SNAP;
  follows = [];
  me = {};
  gets.length = 0;
  posts.length = 0;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'EventSource',
    class {
      close() {}
      addEventListener() {}
    },
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
      // Someone looks at an item: state/look.test.ts.
      if (path.endsWith('/look')) return json({ read: false });
      if (init?.method === 'POST') {
        posts.push({ path, body: init.body as string | undefined });
        return json({ id: 'acme/tienda#9', number: 9, url: 'https://github.com/acme/tienda/issues/9' });
      }
      if (init?.method === 'DELETE') {
        posts.push({ path, body: undefined });
        return json({ ok: true });
      }
      gets.push(path);
      if (path === '/api/auth/me') return json(me);
      if (path === '/api/portal/me') return json(ASKER);
      if (path === '/api/portal/requests') return json([]);
      if (path === '/api/snapshot') return json(snap);
      if (path === '/api/follows') return json({ follows });
      if (/^\/api\/items\/[^/]+$/.test(path)) return json({ runs: [] });
      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The dashboard at a path, as the browser opens it.
async function open(path: string) {
  history.replaceState(null, '', path);
  const { Shell } = await import('./Shell.js');
  const { queryClient } = await import('./state.js');
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.container.querySelector('#shell:not([hidden])')).not.toBeNull());
  return view;
}
const page = () => document.querySelector('.react-page')?.getAttribute('data-page');

describe('the shell, in React', () => {
  it('shows someone with the role Pedidos their page, and reads nothing of the dashboard (#1467)', async () => {
    me = { asker: true, name: 'Laura' };
    history.replaceState(null, '', '/acme/tienda/issues/1');
    const { Shell } = await import('./Shell.js');
    const { queryClient } = await import('./state.js');

    const view = render(
      <QueryClientProvider client={queryClient}>
        <Shell />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'Mis pedidos' })).toBeTruthy();
    expect(view.container.querySelectorAll('#shell')).toHaveLength(1);
    expect(gets.filter((path) => path !== '/api/auth/me' && !path.startsWith('/api/portal/'))).toEqual([]);
  });

  it('routes each path to its page, as app.js did', async () => {
    const routes: Array<[string, string, string]> = [
      ['/', 'today', '/'],
      ['/pedidos', 'requests', '/pedidos'],
      ['/pedidos/7', 'request', '/pedidos/7'],
      ['/reuniones', 'meetings', '/reuniones'],
      ['/reuniones/3', 'meeting', '/reuniones/3'],
      ['/proyectos/4', 'project', '/proyectos/4'],
      ['/despliegues', 'deploys', '/despliegues'],
      ['/metricas', 'metrics', '/metricas'],
      ['/metricas/pedidos', 'requestMetrics', '/metricas/pedidos'],
      ['/metricas/suscripcion', 'subscription', '/metricas/suscripcion'],
      ['/exploraciones', 'explorations', '/exploraciones'],
      ['/exploraciones/acme/web/backoffice', 'exploration', '/exploraciones/acme/web/backoffice'],
      ['/ajustes', 'settings', '/ajustes/perfil'],
      ['/ajustes/repos/acme/web', 'settings', '/ajustes/repos/acme/web'],
      ['/portal', 'settings', '/ajustes/usuarios'],
      ['/acme/tienda/issues/1', 'item', '/acme/tienda/issues/1'],
      // A PR the sidebar doesn't have stays a PR.
      ['/acme/web/pull/5', 'item', '/acme/web/pull/5'],
      // A link from before: it opens, and the address bar takes the path it has now.
      ['/i/acme%2Ftienda%231', 'item', '/acme/tienda/issues/1'],
      ['/no-existe', 'today', '/no-existe'],
    ];
    for (const [path, name, to] of routes) {
      await open(path);
      expect([path, page()]).toEqual([path, name]);
      expect(location.pathname).toBe(to);
      cleanup();
      vi.resetModules();
    }
  });

  it("opens a repo's settings in its workspace's page, also from a link to Repos (#611)", async () => {
    snap = { ...SNAP, integrations: { workspaces: [{ slug: 'tienda', name: 'Tienda', repos: ['acme/web'] }], list: [{ slug: 'tienda', name: 'Tienda' }] } };

    await open('/ajustes/repos/acme/web');

    expect(page()).toBe('settings');
    expect(location.pathname).toBe('/ajustes/workspaces/tienda/acme/web');
    expect(document.querySelector('[data-aj="repos"]')).toBeNull();
    cleanup();
    vi.resetModules();
    await open('/ajustes/workspaces/tienda/acme/web');
    expect(location.pathname).toBe('/ajustes/workspaces/tienda/acme/web');
  });

  it('keeps an admin page for admins', async () => {
    snap = { ...SNAP, access: { admin: false, repos: [{ repo: 'acme/tienda', role: 'todo' }] }, despliegues: false, metrics: false };
    await open('/metricas');
    expect(page()).toBe('today');
  });

  it('has no Métricas until it is turned on, its address either', async () => {
    // Arrange
    snap = { ...SNAP, metrics: false };

    // Act
    await open('/metricas/autonomia');

    // Assert
    expect(page()).toBe('today');
    expect(document.querySelector('[data-mt-page]')).toBeNull();
  });

  // #501, B6d: a Linear team's issues that ronin doesn't have, in its workspace's first repo, after ronin's;
  // each opens its page, as a GitHub issue nobody took (#699).
  it("lists the Linear team's issues to delegate in their repo, and opens one's page by the id it keeps once delegated", async () => {
    const before = vi.mocked(fetch).getMockImplementation()!;
    const read: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path !== '/api/tracker') {
        if (!init?.method || init.method === 'GET') read.push(path);
        return before(input, init);
      }
      const issues = [{ id: 'u-12', key: 'ENG-12', title: 'El total del carrito', url: 'https://linear.app/x/issue/ENG-12', updatedAt: iso(2) }];
      const queues = [{ workspace: 'tienda', name: 'Tienda', label: 'Linear · ENG', repos: ['acme/tienda', 'acme/web'], issues }];
      return new Response(JSON.stringify({ queues }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    await open('/');

    fireEvent.click(await screen.findByText('El total del carrito'));

    expect(screen.queryByText('Linear · ENG')).toBeNull();
    expect([...document.querySelectorAll('.tree .item[data-id]')].map((b) => b.getAttribute('data-id'))).toEqual([
      'acme/tienda#1',
      'acme/tienda#2',
      'tienda/ENG-12',
      'acme/web#3',
    ]);
    expect(screen.queryByText('Delegar')).toBeNull();
    await waitFor(() => expect(read).toContain('/api/items/tienda%2FENG-12/detail'));
    expect(document.querySelector('.item[data-id="tienda/ENG-12"]')?.getAttribute('aria-current')).toBe('true');
  });

  // Another tracker's work goes under its workspace, as pulls once it has a PR; an old /i/ link still opens.
  it("opens another tracker's work at /<workspace>/pulls/<key> once it has a PR, from an old /i/ link too", async () => {
    const work = {
      id: 'tienda/ENG-12',
      repo: 'acme/tienda',
      key: 'ENG-12',
      kind: 'issue',
      title: 'El total del carrito',
      status: 'waiting',
      runs: 0,
      listed: true,
    };
    snap = { ...SNAP, items: [...ITEMS, { ...work, pr: { number: 8, author: 'ronin-bot', isDraft: false, reviewDecision: 'REVIEW_REQUIRED', checks: [] } }] };

    await open('/i/tienda%2FENG-12');

    await waitFor(() => expect(location.pathname).toBe('/tienda/pulls/ENG-12'));
    expect(document.querySelector('.item[data-id="tienda/ENG-12"]')?.getAttribute('aria-current')).toBe('true');
  });

  it("opens another tracker's work without a PR at /<workspace>/issues/<key>", async () => {
    const work = {
      id: 'tienda/ENG-12',
      repo: 'acme/tienda',
      key: 'ENG-12',
      kind: 'issue',
      title: 'El total del carrito',
      status: 'waiting',
      runs: 0,
      listed: true,
    };
    snap = { ...SNAP, items: [...ITEMS, work] };

    await open('/tienda/issues/ENG-12');

    await waitFor(() => expect(page()).toBe('item'));
    expect(location.pathname).toBe('/tienda/issues/ENG-12');
    expect(document.querySelector('.item[data-id="tienda/ENG-12"]')?.getAttribute('aria-current')).toBe('true');
  });

  // #1237: a part's issue, which the list doesn't have, known by its key until its page reads it.
  it("titles another tracker's work the list doesn't have with the title its page read, not its key", async () => {
    snap = { ...SNAP, workspaces: { current: 'tienda', list: [{ slug: 'tienda', name: 'Tienda', repos: ['acme/tienda'] }] } };
    const listed = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).endsWith('/api/items/tienda%2FENG-40/detail')
        ? new Response(JSON.stringify({ work: { tracker: 'Linear', key: 'ENG-40', title: 'Guardar la fecha límite', body: '', url: '', status: 'open' } }), {
            headers: { 'Content-Type': 'application/json' },
          })
        : listed(input, init),
    );

    await open('/tienda/issues/ENG-40');

    await waitFor(() => expect(document.querySelector('#back')?.textContent).toBe('Guardar la fecha límite'));
  });

  // #662: a workspace whose slug changed; a link with the old one opens the work, at the path it has now.
  it("opens another tracker's work from a link with its workspace's old slug, at its path now", async () => {
    const work = {
      id: 'tienda/ENG-12',
      repo: 'acme/tienda',
      key: 'ENG-12',
      kind: 'issue',
      title: 'El total del carrito',
      status: 'waiting',
      runs: 0,
      listed: true,
    };
    const workspaces = { current: 'tienda', list: [{ slug: 'tienda', name: 'Tienda', repos: ['acme/tienda'], aliases: ['default'] }] };
    snap = { ...SNAP, workspaces, items: [...ITEMS, work] };

    await open('/default/issues/ENG-12');

    await waitFor(() => expect(location.pathname).toBe('/tienda/issues/ENG-12'));
    expect(document.querySelector('.item[data-id="tienda/ENG-12"]')?.getAttribute('aria-current')).toBe('true');
  });

  it('counts and filters the sidebar, and opens an issue by its number', async () => {
    const { container } = await open('/');
    expect(screen.getByText('Corriendo ahora').querySelector('.c')?.textContent).toBe('1');
    expect(screen.getByText('En cola').querySelector('.c')?.textContent).toBe('2');
    expect(container.querySelectorAll('.tree .item[data-id]')).toHaveLength(3);
    // The blocked one in its repo, in its place, with its red dot: no group of its own.
    expect([...container.querySelectorAll('.tree .grp')].map((g) => g.textContent)).not.toContain('Necesitan a alguien1');
    expect(container.querySelector('.item[data-id="acme/tienda#2"] .dot')?.className).toContain('crit');
    expect([...container.querySelectorAll('.tree .item[data-id^="acme/tienda"]')].map((b) => b.getAttribute('data-id'))).toEqual([
      'acme/tienda#1',
      'acme/tienda#2',
    ]);
    fireEvent.click(screen.getByText('Corriendo ahora'));
    expect([...container.querySelectorAll('.tree .item[data-id]')].map((b) => b.getAttribute('data-id'))).toEqual(['acme/tienda#1']);
    fireEvent.click(screen.getByText('En cola'));
    expect(container.querySelectorAll('.queue-row')).toHaveLength(2);
    fireEvent.click(screen.getByText('En cola'));
    fireEvent.change(container.querySelector('#proj')!, { target: { value: 'p1' } });
    expect([...container.querySelectorAll('.tree .item[data-id]')].map((b) => b.getAttribute('data-id'))).toEqual(['acme/tienda#2']);
    expect(localStorage.getItem('ronin-scope')).toBe('{"scope":"all","project":"p1"}');
    fireEvent.change(container.querySelector('#proj')!, { target: { value: '' } });
    fireEvent.change(container.querySelector('#q')!, { target: { value: '#77' } });
    fireEvent.click(container.querySelectorAll('.open-n')[1]);
    await waitFor(() => expect(location.pathname).toBe('/acme/web/issues/77'));
    expect(page()).toBe('item');
  });

  it('says no agent is working in Corriendo ahora when nothing runs, as En cola says it (#1237)', async () => {
    snap = { ...SNAP, items: ITEMS.map((item) => ({ ...item, status: item.status === 'running' ? 'open' : item.status })) };
    const { container } = await open('/');

    fireEvent.click(screen.getByText('Corriendo ahora'));

    expect(container.querySelector('.tree .grp')?.textContent).toBe('Agentes trabajando0');
    expect(container.querySelector('.tree .grp-empty')?.textContent).toBe('Ningún agente trabajando ahora.');
  });

  it('lists what the person follows atop the sidebar, opens it and stops following it', async () => {
    follows = [
      { item: 'P-4', kind: 'request', repo: 'acme/tienda', title: 'Exportar a Excel', at: iso(10) },
      { item: 'acme/web#77', kind: 'issue', repo: 'acme/web', title: 'Un issue cerrado', at: iso(20) },
    ];
    const { container } = await open('/');
    await waitFor(() => expect(container.querySelectorAll('.follow-row')).toHaveLength(2));

    const group = container.querySelector('.tree .grp')?.textContent;
    fireEvent.click(screen.getByText('Exportar a Excel'));
    await waitFor(() => expect(page()).toBe('request'));
    fireEvent.click(screen.getByRole('button', { name: 'Dejar de seguir Un issue cerrado' }));

    expect(group).toBe('Siguiendo2');
    await waitFor(() => expect(container.querySelectorAll('.follow-row')).toHaveLength(1));
    expect(posts).toContainEqual({ path: '/api/follows/acme%2Fweb%2377', body: undefined });
  });

  it('marks one thing at a time in the sidebar: a filter leaves a page for Hoy, and a page drops the filter (#655)', async () => {
    await open('/reuniones');
    const pressed = () => [...document.querySelectorAll('#quick button[aria-pressed="true"]')].map((b) => b.textContent?.replace(/\d+$/, ''));

    fireEvent.click(screen.getByText('Corriendo ahora'));
    const onFilter = [pressed(), page(), location.pathname];
    fireEvent.click(screen.getByText('Reuniones'));
    const onPage = [pressed(), page()];
    fireEvent.click(screen.getByText('En cola'));
    fireEvent.click(document.querySelector('#quick [data-home]')!);
    const home = pressed();

    expect(onFilter).toEqual([['Corriendo ahora'], 'today', '/']);
    expect(onPage).toEqual([['Reuniones'], 'meetings']);
    expect(home).toEqual(['Hoy']);
  });

  it('keeps the tab chosen in the address, and opens on it again after reloading (#655)', async () => {
    await open('/acme/web/issues/3?tab=issue');
    const { S, showDoc } = await import('./state.js');
    await waitFor(() => expect(page()).toBe('item'));
    const opened = S.doc['acme/web#3'];

    act(() => showDoc('acme/web#3', 'files'));

    expect(opened).toBe('issue');
    expect(location.pathname + location.search).toBe('/acme/web/issues/3?tab=files');
  });

  it('marks an issue that came from a portal request, and lists no request on its own', async () => {
    const pedido = (number: number, issue?: number) => ({
      number,
      repo: 'acme/tienda',
      title: `Pedido ${number}`,
      status: 'fixing',
      waitsOn: 'ronin',
      running: false,
      person: 'Eva Ficticia',
      lastAt: iso(5),
      ...(issue ? { issue } : {}),
    });
    snap = { ...SNAP, pedidos: [pedido(7, 2), pedido(8)], pedidosTotal: 2 };
    const { container } = await open('/');
    expect(container.querySelector('.item[data-id="acme/tienda#2"] .pd-pn')?.textContent).toBe('P-7');
    expect(container.querySelector('.item[data-id="acme/tienda#1"] .pd-pn')).toBeNull();
    expect(container.querySelector('.tree [data-ped]')).toBeNull();
    expect(container.querySelector('.tree')?.textContent).not.toContain('Pedido 8');
  });

  // #508: until when each quota is out, from the registry, with the window that ran out.
  it('says in the status bar until when an account, the GitHub API or Actions are out', async () => {
    const reset = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
    snap = {
      ...SNAP,
      usage: [
        {
          account: 'cuenta-a',
          claudeConfigDir: '',
          measuredAt: iso(10),
          fiveHour: { utilization: 0.4, resetsAt: reset(2) },
          sevenDay: { utilization: 1, resetsAt: reset(72) },
        },
      ],
      quotas: [
        { resource: 'claude:cuenta-a', kind: 'claude', name: 'cuenta-a', state: 'exhausted', resetAt: reset(72), window: 'seven_day', source: 'claude-run' },
        { resource: 'github-api:ronin-bot', kind: 'github-api', name: 'ronin-bot', state: 'exhausted', resetAt: reset(0.5), source: 'headers' },
        { resource: 'actions:acme/web', kind: 'actions', name: 'acme/web', state: 'exhausted', resetAt: reset(24 * 11), source: 'ci' },
      ],
    };

    const { container } = await open('/');

    const bar = container.querySelector('#statusbar')!;
    const meter = bar.querySelector('.meter.out')!;
    expect(meter.textContent).toContain('sin cuota hasta');
    expect(meter.getAttribute('title')).toContain('se agotó la semanal');
    expect(bar.textContent).toContain('API de GitHub sin cuota hasta');
    // One kept from when ronin followed the Actions minutes.
    expect(bar.textContent).not.toContain('Actions');
  });

  // #508: an item of a repo whose account is out says until when, and that it costs no attempt.
  it("shows on an item that it waits for its repo's quota", async () => {
    snap = { ...SNAP, quotaWaits: [{ repo: 'acme/tienda', resetAt: new Date(NOW + 3_600_000).toISOString(), window: 'five_hour' }] };

    const { container } = await open('/');
    fireEvent.click(container.querySelector('.item[data-id="acme/tienda#1"]')!);
    await waitFor(() => expect(page()).toBe('item'));

    const notice = container.querySelector('.react-page .blockbar')!.textContent;
    expect(notice).toContain('Espera cuota del agente');
    expect(notice).toContain('Se agotó la ventana de 5 h');
    expect(notice).toContain('no gasta intentos');
  });

  // #504: a repo whose last ticks went over the target says so, with by how much.
  it("says in the status bar and in Runner that a repo's tick is slow", async () => {
    snap = {
      ...SNAP,
      runner: {
        ...(SNAP.runner as object),
        tick: { slow: [{ repo: 'acme/tienda', ticks: 6, p50Ms: 43_000, githubCalls: 31, budget: { ms: 15_000, githubCalls: 20 } }] },
      },
    };

    const { container } = await open('/');

    const slow = [...container.querySelectorAll('#statusbar span')].find((s) => s.textContent === 'tick lento')!;
    expect(slow.getAttribute('title')).toBe(
      'tienda: 43 s y 31 llamadas a GitHub de mediana en sus últimos 6 ticks sin agentes, y el objetivo es ≤ 15 s y ≤ 20 llamadas',
    );
    fireEvent.click(screen.getByRole('button', { name: /sin tick hoy/ }));
    expect(screen.getByRole('dialog', { name: 'Runner' }).textContent).toContain('Tick lentotienda: 43 s y 31 llamadas');
  });

  it('says nothing of the tick while it is within its target', async () => {
    const { container } = await open('/');

    fireEvent.click(screen.getByRole('button', { name: /sin tick hoy/ }));

    expect(container.querySelector('#statusbar')?.textContent).not.toMatch(/tick lento/i);
  });

  it('leaves the right column to the chat, with the item told by its page (#1078)', async () => {
    const { container } = await open('/');
    const ctx = () => container.querySelector('#ctx')!;
    expect(ctx().querySelector('.ctx-tools')).not.toBeNull();
    fireEvent.click(container.querySelector('.item[data-id="acme/tienda#2"]')!);
    await waitFor(() => expect(page()).toBe('item'));
    expect(ctx().textContent).not.toContain('Necesito saber cuántas cuotas');
    expect(container.querySelector('.react-page .blockbar .why')?.textContent).toContain('Bloqueado hace 1h. Necesito saber cuántas cuotas');
    expect(container.querySelector('.react-page .head')?.textContent).toContain('Linear TND-2 ↗');
    // The tabs of the items open, and closing the last one goes home.
    expect([...container.querySelectorAll('.tab .l')].map((t) => t.textContent)).toEqual(['El total no suma el envío', 'Cobrar en cuotas']);
    fireEvent.click(container.querySelectorAll('.tab .x')[1]);
    await waitFor(() => expect(location.pathname).toBe('/acme/tienda/issues/1'));
  });

  it('shows the chat beside a pull request, as on the other pages (#1207)', async () => {
    // Act
    const { container } = await open('/acme/web/pull/5');
    await waitFor(() => expect(page()).toBe('item'));

    // Assert
    expect(container.querySelector('#shell')?.className).not.toContain('chat-hidden');
    expect(container.querySelector('.chat-open')).toBeNull();
  });

  it('opens an item over the tab shown, unless it is pinned', async () => {
    const { container } = await open('/');
    const tabs = () => [...container.querySelectorAll('.tab .l')].map((t) => t.textContent);
    fireEvent.click(container.querySelector('.tab .open')!);
    await waitFor(() => expect(page()).toBe('item'));
    fireEvent.click(container.querySelector('.item[data-id="acme/tienda#2"]')!);
    await waitFor(() => expect(tabs()).toEqual(['Cobrar en cuotas']));
    fireEvent.click(container.querySelector('.tab .pin')!);
    expect(container.querySelector('.tab.pinned .pin')?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(container.querySelector('.item[data-id="acme/web#3"]')!);
    await waitFor(() => expect(tabs()).toEqual(['Cobrar en cuotas', 'El menú no cierra']));
  });

  it("opens an issue's PR as the issue, on the PR's tab", async () => {
    const { container } = await open('/acme/web/issues/3');
    await waitFor(() => expect(location.pathname).toBe('/acme/web/issues/3'));
    expect([...container.querySelectorAll('.tab .l')].map((t) => t.textContent)).toEqual(['El total no suma el envío', 'El menú no cierra']);
  });

  it("opens a slice's PR on its own page, merged or moving the issue", async () => {
    const slices = [
      { index: 0, title: 'Columnas', prNumber: 5, status: 'merged' },
      { index: 1, title: 'Endpoint', prNumber: 4, status: 'open' },
      { index: 2, title: 'Pestaña', prNumber: null, status: 'pending' },
    ];
    snap = { ...SNAP, items: ITEMS.map((item) => (item.id === 'acme/web#3' ? { ...item, slices } : item)) };
    const { container } = await open('/acme/web/issues/3');
    const kid = (n: number) => [...container.querySelectorAll('.kid')].find((k) => k.textContent?.endsWith(`#${n}`))!;
    fireEvent.click(kid(5));
    await waitFor(() => expect(location.pathname).toBe('/acme/web/pull/5'));
    expect(kid(5).getAttribute('aria-current')).toBe('true');
    fireEvent.click(kid(4));
    await waitFor(() => expect(location.pathname).toBe('/acme/web/pull/4'));
    expect([...container.querySelectorAll('.tab .l')].map((t) => t.textContent).at(-1)).toBe('#4');
  });

  it("shows an issue with a single slice as any other, marked on its PR's page", async () => {
    const slices = [{ index: 0, title: 'El menú no cierra', prNumber: 5, status: 'open' }];
    snap = { ...SNAP, items: ITEMS.map((item) => (item.id === 'acme/web#3' ? { ...item, slices } : item)) };

    const { container } = await open('/acme/web/pull/5');

    const row = container.querySelector('.item[data-id="acme/web#3"]')!;
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.querySelector('.ring-c')).toBeNull();
    expect(row.textContent).not.toContain('slice');
    expect(row.closest('.pgroup')).toBeNull();
    expect(container.querySelector('.kid')).toBeNull();
  });

  it('opens a slice planned with its detail on its issue, with whose it is, what it needs and the arrows (#1002)', async () => {
    const issue = (n: number) => ({ id: `acme/web#${n}`, key: `acme/web#${n}`, url: `https://github.com/acme/web/issues/${n}` });
    const slices = [
      { index: 0, title: 'Columnas', prNumber: 5, status: 'merged', dependsOn: [], issue: issue(11) },
      { index: 1, title: 'Endpoint', prNumber: 4, status: 'open', dependsOn: [0], issue: issue(12) },
      { index: 2, title: 'Pestaña', prNumber: null, status: 'pending', dependsOn: [1], issue: issue(13) },
    ];
    snap = { ...SNAP, items: ITEMS.map((item) => (item.id === 'acme/web#3' ? { ...item, slices } : item)) };
    const { container } = await open('/acme/web/issues/3');
    const kid = (title: string) => [...container.querySelectorAll('.pgroup .kid')].find((k) => k.textContent?.includes(title))!;

    fireEvent.click(kid('Endpoint'));
    await waitFor(() => expect(location.pathname).toBe('/acme/web/issues/12'));
    expect(location.search).toBe('?tab=issue');

    // Whose it is in the crumb (#1231); the part it needed is merged, so it no longer says it.
    const chips = [...container.querySelectorAll('.head .goped')].map((c) => c.textContent);
    expect(container.querySelector('.head .crumb')!.textContent).toContain('› Parte 2 de 3');
    expect(chips).not.toContain('depende de la parte 1');
    expect(kid('Endpoint').getAttribute('aria-current')).toBe('true');
    fireEvent.click(container.querySelector('.slice-nav [aria-label="Parte siguiente"]')!);
    await waitFor(() => expect(location.pathname).toBe('/acme/web/issues/13'));
  });

  it('marks the slice ronin implements as running, and opens its issue', async () => {
    const slices = [
      { index: 0, title: 'Columnas', prNumber: 5, status: 'open' },
      { index: 1, title: 'Endpoint', prNumber: null, status: 'pending' },
    ];
    const lastRun = { runId: 'r9', taskType: 'implement-slice', state: 'running', sliceIndex: 1, startedAt: new Date().toISOString() };
    snap = { ...SNAP, items: ITEMS.map((item) => (item.id === 'acme/web#3' ? { ...item, status: 'running', lastRun, slices } : item)) };
    const { container } = await open('/acme/web/pull/5');
    const kid = [...container.querySelectorAll('.kid')].find((k) => k.textContent?.includes('Endpoint'))!;

    fireEvent.click(kid);

    expect(kid.querySelector('.age')?.textContent).toBe('corriendo');
    expect(kid.querySelector('.dot.pending')).toBeNull();
    await waitFor(() => expect(location.pathname).toBe('/acme/web/issues/3'));
  });

  it('goes to the next PR that waits on a decision with ]p', async () => {
    await open('/');
    fireEvent.keyDown(document, { key: ']' });
    fireEvent.keyDown(document, { key: 'p' });
    await waitFor(() => expect(location.pathname).toBe('/acme/web/issues/3'));
  });

  it('creates an issue with the same body app.js sent', async () => {
    const { container } = await open('/');
    fireEvent.click(container.querySelector('[data-new="acme/tienda"]')!);
    // The dialog is its own file (#504).
    await waitFor(() => expect(document.getElementById('ni-title')).not.toBeNull());
    fireEvent.change(container.ownerDocument.getElementById('ni-title')!, { target: { value: 'El cupón no se aplica' } });
    fireEvent.change(container.ownerDocument.getElementById('ni-body')!, { target: { value: 'Pasos.' } });
    fireEvent.click(container.ownerDocument.querySelector('[name="ni-after"][value="spike"]')!);
    fireEvent.change(container.ownerDocument.getElementById('ni-instr')!, { target: { value: 'mirá   el carrito' } });
    fireEvent.change(container.ownerDocument.getElementById('ni-project')!, { target: { value: 'p1' } });
    expect(container.ownerDocument.getElementById('ni-line')?.textContent).toBe('@ronin-bot /spike tienda mirá el carrito');
    await act(async () => {
      fireEvent.click(container.ownerDocument.getElementById('ni-yes')!);
    });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].path).toBe('/api/repos/acme/tienda/issues');
    expect(JSON.parse(posts[0].body!)).toEqual({
      title: 'El cupón no se aplica',
      body: 'Pasos.',
      after: 'spike',
      key: expect.stringMatching(/^[0-9a-f-]{32,36}$/),
      app: 'tienda',
      instruction: 'mirá   el carrito',
      projectId: 'p1',
    });
    await waitFor(() => expect(container.ownerDocument.querySelector('.toast')?.textContent).toContain('Listo: creaste #9 y pediste /spike.'));
    await waitFor(() => expect(location.pathname).toBe('/acme/tienda/issues/9'));
  });

  // In a workspace whose issues are in Linear, it's created there: no /spike, no comment, and its page is the work's.
  it("creates the issue in the workspace's tracker, offers no /spike, and opens the work's page", async () => {
    const linearWords = {
      change: { one: 'pull request', many: 'pull requests', article: 'el', prefix: '#' },
      issue: { one: 'issue', many: 'issues', article: 'el', prefix: '' },
    };
    const work = {
      id: 'tienda/ENG-13',
      repo: 'acme/tienda',
      key: 'ENG-13',
      kind: 'issue',
      title: 'El cupón no se aplica',
      status: 'waiting',
      runs: 0,
      listed: true,
    };
    snap = { ...SNAP, vocabulary: { 'acme/tienda': linearWords } };
    const before = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/tracker')
        return json({ queues: [{ workspace: 'tienda', name: 'Tienda', label: 'Linear · ENG', repos: ['acme/tienda'], issues: [] }] });
      if (init?.method === 'POST' && !path.endsWith('/look')) {
        posts.push({ path, body: init.body as string | undefined });
        snap = { ...snap, items: [...ITEMS, work] };
        return json({ id: 'tienda/ENG-13', key: 'ENG-13', url: 'https://linear.app/x/issue/ENG-13', workId: 'w1' });
      }
      return before(input, init);
    });
    const { container } = await open('/');
    await waitFor(() => expect(document.querySelector('[data-new="acme/tienda"]')).not.toBeNull());
    const { queryClient, TRACKER_KEY } = await import('./state.js');
    await waitFor(() => expect(queryClient.getQueryData(TRACKER_KEY)).toBeTruthy());

    fireEvent.click(container.querySelector('[data-new="acme/tienda"]')!);
    // The dialog is its own file (#504).
    await waitFor(() => expect(document.getElementById('ni-title')).not.toBeNull());
    fireEvent.change(container.ownerDocument.getElementById('ni-title')!, { target: { value: 'El cupón no se aplica' } });
    const offered = [...container.ownerDocument.querySelectorAll<HTMLInputElement>('[name="ni-after"]')].map((input) => input.value);
    const help = container.ownerDocument.querySelector('.dlg-new .help')?.textContent;
    fireEvent.click(container.ownerDocument.querySelector('[name="ni-after"][value="assign"]')!);
    await act(async () => {
      fireEvent.click(container.ownerDocument.getElementById('ni-yes')!);
    });

    expect(offered).toEqual(['none', 'assign', 'spec']);
    expect(help).toContain('Se crea en Linear · ENG');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0].body!)).toMatchObject({ after: 'assign' });
    await waitFor(() => expect(container.ownerDocument.querySelector('.toast')?.textContent).toContain('Listo: creaste ENG-13 y lo delegaste.'));
    await waitFor(() => expect(location.pathname).toBe('/tienda/issues/ENG-13'));
  });

  it("offers the tracker's types with its default chosen, and sends the one picked (#1022)", async () => {
    const types = [
      { id: '2', name: 'Historia', default: false },
      { id: '3', name: 'Tarea', default: true },
    ];
    const before = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/tracker')
        return json({ queues: [{ workspace: 'tienda', name: 'Tienda', label: 'JIRA · SHOP', repos: ['acme/tienda'], issues: [], types }] });
      if (init?.method === 'POST' && !path.endsWith('/look')) {
        posts.push({ path, body: init.body as string | undefined });
        return json({ id: 'tienda/SHOP-13', key: 'SHOP-13', url: 'https://northwind.atlassian.net/browse/SHOP-13', workId: 'w1' });
      }
      return before(input, init);
    });
    const { container } = await open('/');
    const { queryClient, TRACKER_KEY } = await import('./state.js');
    await waitFor(() => expect(queryClient.getQueryData(TRACKER_KEY)).toBeTruthy());

    fireEvent.click(container.querySelector('[data-new="acme/tienda"]')!);
    // The dialog is its own file (#504).
    await waitFor(() => expect(document.getElementById('ni-title')).not.toBeNull());
    fireEvent.change(container.ownerDocument.getElementById('ni-title')!, { target: { value: 'El cupón no se aplica' } });
    const select = container.ownerDocument.getElementById('ni-type') as HTMLSelectElement;
    const preselected = select.value;
    fireEvent.change(select, { target: { value: '2' } });
    await act(async () => {
      fireEvent.click(container.ownerDocument.getElementById('ni-yes')!);
    });

    expect(preselected).toBe('3');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0].body!)).toMatchObject({ title: 'El cupón no se aplica', type: '2' });
  });

  // A repo added to the workspace after the sidebar read its tracker: the dialog reads it again.
  it("says the workspace's tracker for a repo the sidebar's last read didn't have yet", async () => {
    const types = [
      { id: '2', name: 'Historia', default: false },
      { id: '3', name: 'Tarea', default: true },
    ];
    let repos: string[] = [];
    const before = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/tracker') return json({ queues: [{ workspace: 'tienda', name: 'Tienda', label: 'JIRA · SHOP', repos, issues: [], types }] });
      return before(input, init);
    });
    const { container } = await open('/');
    const { queryClient, TRACKER_KEY } = await import('./state.js');
    await waitFor(() => expect(queryClient.getQueryData(TRACKER_KEY)).toBeTruthy());
    repos = ['acme/tienda'];

    fireEvent.click(container.querySelector('[data-new="acme/tienda"]')!);

    const help = () => container.ownerDocument.querySelector('.dlg-new .help')?.textContent;
    await waitFor(() => expect(help()).toContain('Se crea en JIRA · SHOP'));
    expect((container.ownerDocument.getElementById('ni-type') as HTMLSelectElement).value).toBe('3');
  });

  it('in personal mode, delegates the new issue and offers no /spike or /spec (#503)', async () => {
    snap = { ...SNAP, install: { preset: 'personal', people: 'one', ownAccount: true, takes: 'delegated', webhooks: false, probe: true, previews: 'local' } };
    const { container } = await open('/');
    fireEvent.click(container.querySelector('[data-new="acme/tienda"]')!);
    // The dialog is its own file (#504).
    await waitFor(() => expect(document.getElementById('ni-title')).not.toBeNull());
    fireEvent.change(container.ownerDocument.getElementById('ni-title')!, { target: { value: 'El cupón no se aplica' } });

    const offered = [...container.ownerDocument.querySelectorAll<HTMLInputElement>('[name="ni-after"]')].map((input) => input.value);
    fireEvent.click(container.ownerDocument.querySelector('[name="ni-after"][value="assign"]')!);
    const button = container.ownerDocument.getElementById('ni-yes')?.textContent;
    await act(async () => {
      fireEvent.click(container.ownerDocument.getElementById('ni-yes')!);
    });

    expect(offered).toEqual(['none', 'assign']);
    expect(button).toBe('Crear y delegar');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0].body!)).toMatchObject({ after: 'assign' });
    await waitFor(() => expect(container.ownerDocument.querySelector('.toast')?.textContent).toContain('Listo: creaste #9 y lo delegaste.'));
  });

  // #1137: as Delegar a ronin, Nuevo issue chooses what the work runs with.
  it('delegates the new issue with the level or model chosen, and sends none by default', async () => {
    // Arrange
    const before = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/repos/acme/tienda/run-choices')
        return new Response(
          JSON.stringify({
            level: 'balanced',
            agents: [
              {
                id: '9',
                integration: 'codex',
                account: 'equipo',
                default: true,
                levels: {
                  fast: { model: 'gpt-9-luna-mini', effort: 'low' },
                  balanced: { model: 'gpt-9-luna-mini', effort: 'medium' },
                  advanced: { model: 'gpt-9-luna', effort: 'high' },
                  ultra: null,
                },
                others: [],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      return before(input, init);
    });
    const { container } = await open('/');
    const doc = container.ownerDocument;
    fireEvent.click(container.querySelector('[data-new="acme/tienda"]')!);
    await waitFor(() => expect(doc.getElementById('ni-title')).not.toBeNull());
    fireEvent.change(doc.getElementById('ni-title')!, { target: { value: 'El cupón no se aplica' } });
    const hidden = doc.getElementById('dlg-run');

    // Act
    fireEvent.click(doc.querySelector('[name="ni-after"][value="assign"]')!);
    const select = await waitFor(() => {
      const found = doc.getElementById('dlg-run') as HTMLSelectElement | null;
      expect(found).not.toBeNull();

      return found!;
    });
    const byDefault = doc.getElementById('dlg-run-line')!.textContent;
    fireEvent.change(select, { target: { value: '9|fast' } });
    const fast = doc.getElementById('dlg-run-line')!.textContent;
    await act(async () => {
      fireEvent.click(doc.getElementById('ni-yes')!);
    });

    // Assert
    expect(hidden).toBeNull();
    expect([byDefault, fast]).toEqual(['gpt-9-luna-mini · medium', 'gpt-9-luna-mini · low']);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0].body!)).toMatchObject({ after: 'assign', run: { agent: '9', level: 'fast' } });
  });

  it('reads the open item’s commands again when the stream says one changed in its repo (#446)', async () => {
    const sources: Array<{ url: string; on: Record<string, (e: { data: string }) => void> }> = [];
    vi.stubGlobal(
      'EventSource',
      class {
        on: Record<string, (e: { data: string }) => void> = {};
        onerror: (() => void) | null = null;
        constructor(public url: string) {
          sources.push(this);
        }
        addEventListener(type: string, fn: (e: { data: string }) => void) {
          this.on[type] = fn;
        }
        close() {}
      },
    );
    await open('/acme/tienda/issues/1');
    const live = sources.find((s) => s.url === '/api/events')!;
    expect(live).toBeDefined();
    const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === '/api/items/acme%2Ftienda%231').length;
    const before = reads();
    act(() => live.on.command({ data: JSON.stringify({ type: 'command', repo: 'acme/web', number: 3, status: 'queued' }) }));
    expect(reads()).toBe(before);
    act(() => live.on.command({ data: JSON.stringify({ type: 'command', repo: 'acme/tienda', number: 1, status: 'running' }) }));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it('reads another tracker’s open item again on the events of the repo it’s in', async () => {
    // Arrange
    const sources: Array<{ url: string; on: Record<string, (e: { data: string }) => void> }> = [];
    vi.stubGlobal(
      'EventSource',
      class {
        on: Record<string, (e: { data: string }) => void> = {};
        onerror: (() => void) | null = null;
        constructor(public url: string) {
          sources.push(this);
        }
        addEventListener(type: string, fn: (e: { data: string }) => void) {
          this.on[type] = fn;
        }
        close() {}
      },
    );
    snap = { ...SNAP, items: [...ITEMS, { ...ITEMS[0], id: 'contoso/DEV-12', key: 'DEV-12', repo: 'acme/tienda' }] };
    await open('/contoso/issues/DEV-12');
    const live = sources.find((s) => s.url === '/api/events')!;
    const reads = (path: string) => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === path).length;
    const runs = () => reads('/api/items/contoso%2FDEV-12');
    const details = () => reads('/api/items/contoso%2FDEV-12/detail');
    await waitFor(() => expect([runs() > 0, details() > 0]).toEqual([true, true]));
    const before = { runs: runs(), details: details() };

    // Act: first another repo's, then its own.
    act(() => live.on.command({ data: JSON.stringify({ type: 'command', repo: 'acme/web', number: 3, status: 'queued' }) }));
    act(() => live.on.github({ data: JSON.stringify({ type: 'github', repo: 'acme/web', numbers: [3] }) }));
    const unrelated = { runs: runs(), details: details() };
    act(() => live.on.command({ data: JSON.stringify({ type: 'command', repo: 'acme/tienda', number: 42, status: 'queued' }) }));
    act(() => live.on.github({ data: JSON.stringify({ type: 'github', repo: 'acme/tienda', numbers: [42] }) }));

    // Assert
    expect(unrelated).toEqual(before);
    await waitFor(() => expect({ runs: runs(), details: details() }).toEqual({ runs: before.runs + 1, details: before.details + 1 }));
  });

  it('reads the open item’s page again when a command of its repo ended, or the probe saw it change (#641)', async () => {
    const sources: Array<{ url: string; on: Record<string, (e: { data: string }) => void> }> = [];
    vi.stubGlobal(
      'EventSource',
      class {
        on: Record<string, (e: { data: string }) => void> = {};
        onerror: (() => void) | null = null;
        constructor(public url: string) {
          sources.push(this);
        }
        addEventListener(type: string, fn: (e: { data: string }) => void) {
          this.on[type] = fn;
        }
        close() {}
      },
    );
    await open('/acme/tienda/issues/1');
    const live = sources.find((s) => s.url === '/api/events')!;
    const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === '/api/items/acme%2Ftienda%231/detail').length;
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    const before = reads();

    act(() => live.on.command({ data: JSON.stringify({ type: 'command', repo: 'acme/tienda', number: 1, status: 'running' }) }));
    act(() => live.on.github({ data: JSON.stringify({ type: 'github', repo: 'acme/web', numbers: [3] }) }));
    const unrelated = reads();
    act(() => live.on.command({ data: JSON.stringify({ type: 'command', repo: 'acme/tienda', number: 1, status: 'done' }) }));
    await waitFor(() => expect(reads()).toBe(before + 1));
    act(() => live.on.github({ data: JSON.stringify({ type: 'github', repo: 'acme/tienda', numbers: [1] }) }));

    expect(unrelated).toBe(before);
    await waitFor(() => expect(reads()).toBe(before + 2));
  });

  it('opens the stream again when it closed for good, and reads the chat again once it’s back (#1184)', async () => {
    // Arrange
    const sources: Array<{ url: string; readyState: number; onerror: (() => void) | null; on: Record<string, (e: { data: string }) => void> }> = [];
    vi.stubGlobal(
      'EventSource',
      class {
        on: Record<string, (e: { data: string }) => void> = {};
        onerror: (() => void) | null = null;
        readyState = 1;
        constructor(public url: string) {
          sources.push(this);
        }
        addEventListener(type: string, fn: (e: { data: string }) => void) {
          this.on[type] = fn;
        }
        close() {}
      },
    );
    await open('/acme/tienda/issues/1');
    const streams = () => sources.filter((s) => s.url === '/api/events');
    const chatReads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).startsWith('/api/chat?')).length;
    const first = streams()[0];

    // Act: a 502 while the API restarts closes it for good.
    first.readyState = 2;
    act(() => first.onerror!());
    await waitFor(() => expect(streams()).toHaveLength(2), { timeout: 3_000 });
    const before = chatReads();
    act(() => streams()[1].on.ready({ data: '{}' }));

    // Assert
    await waitFor(() => expect(chatReads()).toBeGreaterThan(before));
  });

  it('goes to the login with email and password when there is no session (#617)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'sin sesión' }), { status: 401 })),
    );
    history.replaceState(null, '', '/');
    const { Shell } = await import('./Shell.js');
    const { queryClient } = await import('./state.js');
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <Shell />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(container.querySelector('#login:not([hidden])')).not.toBeNull());
    expect(container.querySelector('#shell')?.hasAttribute('hidden')).toBe(true);
    expect(container.querySelector('#login-why')).toBeNull();
    expect(container.querySelector('#login input[type=email]')).not.toBeNull();
    expect(container.querySelector('#login input[type=password]')).not.toBeNull();
  });

  it('opens the page to set the password from the link of the email, and enters with it', async () => {
    const fetchMock = vi.fn(async (path: string) =>
      path === '/api/auth/link'
        ? new Response(JSON.stringify({ name: 'Ana', email: 'persona@gmail.com', login: 'ana', kind: 'invite' }), { status: 200 })
        : path === '/api/auth/password'
          ? new Response(JSON.stringify({ login: 'ana' }), { status: 200 })
          : new Response(JSON.stringify({ error: 'sin sesión' }), { status: 401 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const replace = vi.fn();
    vi.stubGlobal('location', { ...location, pathname: '/contrasena', search: '?token=abc', hash: '', replace });
    const { Shell } = await import('./Shell.js');
    const { queryClient } = await import('./state.js');
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <Shell />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(container.textContent).toContain('Crea tu contraseña'));

    const [first, second] = container.querySelectorAll<HTMLInputElement>('#login input[type=password]');
    fireEvent.change(first, { target: { value: 'una-contraseña-larga' } });
    fireEvent.change(second, { target: { value: 'una-contraseña-larga' } });
    fireEvent.submit(container.querySelector('#login form')!);

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/password',
      expect.objectContaining({ body: JSON.stringify({ token: 'abc', password: 'una-contraseña-larga' }) }),
    );
    vi.unstubAllGlobals();
  });

  it('in personal mode, says how to get a link instead of offering GitHub (#503)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'sin sesión', entry: 'link' }), { status: 401 })),
    );
    history.replaceState(null, '', '/');
    const { Shell } = await import('./Shell.js');
    const { queryClient } = await import('./state.js');

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <Shell />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(container.querySelector('#login:not([hidden])')).not.toBeNull());
    expect(container.querySelector('#login input')).toBeNull();
    expect(container.querySelector('#login-link')?.textContent).toContain('scripts/local.sh open');
  });

  it('keeps the notice to log in again over a dialog while reads as ronin go well, until its login is opened', async () => {
    await open('/acme/web/issues/3');
    const { api, showLogin, Unauthorized } = await import('./state.js');
    const scrim = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'scrim' }));
    act(() => {
      showLogin(new Unauthorized('Tu sesión del tablero venció. Vuelve a entrar.'));
    });
    const link = () => document.querySelector<HTMLAnchorElement>('#relogin a');
    expect(link()?.getAttribute('href')).toBe('/');
    await act(async () => {
      await api('/api/snapshot');
    });
    expect(link()).not.toBeNull();
    fireEvent.click(link()!);
    await act(async () => {
      await api('/api/snapshot');
    });
    expect(link()).toBeNull();
    scrim.remove();
  });
});

// The workspace the dashboard is in (#708): the server narrows what's read
// to the one in the cookie, and answers with it and the person's others.
describe('the workspace menu', () => {
  const WORKSPACES = {
    current: 'acme',
    list: [
      { slug: 'acme', name: 'Acme', repos: ['acme/tienda'] },
      { slug: 'northwind', name: 'Northwind Traders', repos: ['northwind/shoppingcart', 'northwind/backoffice'] },
    ],
  };

  beforeEach(() => {
    document.cookie = 'ronin_workspace=; Max-Age=0; Path=/';
  });

  it('shows the workspace with its initials, and moves who, theme and logout out of the status bar', async () => {
    snap = { ...SNAP, workspaces: WORKSPACES };

    await open('/');
    fireEvent.click(document.querySelector('#ws-trigger')!);

    expect(document.querySelector('#ws-trigger')?.textContent).toBe('ACAcme');
    expect(document.querySelector('.brand .seal')).not.toBeNull();
    expect([...document.querySelectorAll('.wsm [role=menuitem]')].map((b) => b.textContent)).toEqual([
      'Preferencias',
      'Tema claro',
      'Ajustes del workspace',
      'Invitar y gestionar personas',
      'Reportar un error',
      'Cambiar de workspace',
      'Cerrar sesión',
    ]);
    expect(document.querySelector('#statusbar')?.textContent).not.toMatch(/ana-dev|Tema|Salir/);
  });

  it('changes workspace from the list: the cookie, and Hoy read again', async () => {
    snap = { ...SNAP, workspaces: WORKSPACES };
    await open('/acme/tienda/issues/1');
    fireEvent.click(document.querySelector('#ws-trigger')!);
    fireEvent.click(screen.getByText('Cambiar de workspace'));

    const rows = [...document.querySelectorAll('.wss [role=menuitemradio]')];
    const checked = rows.map((r) => r.getAttribute('aria-checked'));
    snap = { ...SNAP, items: [], workspaces: { ...WORKSPACES, current: 'northwind' } };
    fireEvent.click(rows[1]);
    expect(rows.map((r) => r.textContent)).toEqual(['ACAcme1 repositorio', 'NTNorthwind Traders2 repositorios']);
    expect(checked).toEqual(['true', 'false']);
    expect(document.cookie).toContain('ronin_workspace=northwind');
    await waitFor(() => expect(location.pathname).toBe('/'));
    expect(document.querySelector('#ws-trigger')?.textContent).toBe('NTNorthwind Traders');
  });

  it('keeps the list open while the pointer crosses the gap to it, and closes it when the pointer goes', async () => {
    snap = { ...SNAP, workspaces: WORKSPACES };
    await open('/');
    fireEvent.click(document.querySelector('#ws-trigger')!);
    const row = document.querySelector('.ws-switch')!;
    fireEvent.mouseEnter(row);
    vi.useFakeTimers();

    fireEvent.mouseLeave(row);
    act(() => void vi.advanceTimersByTime(100));
    fireEvent.mouseEnter(row);
    act(() => void vi.advanceTimersByTime(500));
    const crossed = document.querySelector('.wss');
    fireEvent.mouseLeave(row);
    act(() => void vi.advanceTimersByTime(300));
    vi.useRealTimers();

    expect(crossed).not.toBeNull();
    expect(document.querySelector('.wss')).toBeNull();
  });

  it('without another workspace, nor admin, offers neither the change nor the settings', async () => {
    snap = { ...SNAP, access: { admin: false, repos: [] }, workspaces: { current: 'acme', list: [WORKSPACES.list[0]] } };

    await open('/');
    fireEvent.click(document.querySelector('#ws-trigger')!);

    expect([...document.querySelectorAll('.wsm [role=menuitem]')].map((b) => b.textContent)).toEqual([
      'Preferencias',
      'Tema claro',
      'Reportar un error',
      'Cerrar sesión',
    ]);
  });

  it('opens a link to an item of another workspace in that workspace', async () => {
    snap = { ...SNAP, workspaces: { ...WORKSPACES, current: 'northwind' } };

    await open('/acme/tienda/issues/1');
    await waitFor(() => expect(page()).toBe('item'));

    expect(document.cookie).toContain('ronin_workspace=acme');
    expect(location.pathname).toBe('/acme/tienda/issues/1');
  });
});
