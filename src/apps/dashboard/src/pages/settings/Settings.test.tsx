// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import type { SettingsView } from '@apps/dashboard/src/shell/hooks.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { RepoBranch } from './model.js';
import { Settings } from './Settings.js';

// Invented data: a team at "acme" with two repos.
const setting = (key: string, value: number, extra = {}) => ({
  key,
  type: 'int',
  value,
  source: 'defecto',
  base: value,
  min: 0,
  max: 100,
  ...extra,
});
const notificaciones = [
  { repo: 'acme/tienda', events: ['bloqueo'], chosen: true },
  { repo: 'acme/web', events: [], chosen: false },
];
const PAGE = {
  admin: {
    me: { login: 'ana-dev', admin: true },
    perfil: { name: 'Ana Dev', email: 'persona@gmail.com' },
    notificaciones,
    notifyTo: 'equipo@example.com',
    linear: [],
    jira: [],
    valores: [
      setting('dashboard.sessionDays', 7),
      setting('portal.dailyLimit', 8, { source: 'tablero', base: 5 }),
      { key: 'metrics.enabled', type: 'bool', value: false, base: false, source: 'defecto' },
      setting('portal.atOnceLimit', 3),
      setting('portal.priorityDailyLimit', 1),
      setting('portal.sessionDays', 30),
      setting('portal.remindHours', 12),
      setting('portal.expireHours', 24),
    ],
    fixed: { previewPortRange: '20000-20999', runnerId: 'runner-1', githubLogin: 'ronin-bot' },
    agente: { models: ['opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'], model: 'opus', effort: 'high' },
    portal: { url: 'https://portal.example.com' },
    dashboard: { url: '' },
  },
  member: { me: { login: 'beto-qa', admin: false }, perfil: {}, notificaciones, linear: [], jira: [] },
};
const USER = {
  login: 'beto-qa',
  name: 'Beto QA',
  email: 'otra@gmail.com',
  role: 'member',
  envAdmin: false,
  lastSeenAt: '2026-10-20T10:00:00Z',
  notificaciones,
  // #713: their role in each workspace.
  workspaces: [
    { slug: 'default', name: 'Northwind', role: null, default: 'todo', exceptions: 0 },
    { slug: 'contoso', name: 'Contoso', role: 'lectura', default: 'ninguno', exceptions: 1 },
  ],
};
// Contoso's Acceso (#713): an admin, and two members, one with a repo of their own.
const repoOf = (repo: string, role: string, own = {}) => ({ repo, role, desplegar: false, own });
const CONTOSO_REPOS = ['acme/web', 'acme/api', 'acme/docs', 'acme/landing'];
const ACCESS = {
  workspace: { slug: 'contoso', name: 'Contoso' },
  repos: CONTOSO_REPOS,
  deploys: true,
  default: 'lectura',
  people: [
    { login: 'ana-dev', admin: true, envAdmin: true, role: null, desplegar: true, repos: CONTOSO_REPOS.map((r) => repoOf(r, 'todo')) },
    {
      login: 'beto-qa',
      name: 'Beto QA',
      admin: false,
      envAdmin: false,
      role: 'todo',
      desplegar: false,
      repos: [repoOf('acme/web', 'todo'), repoOf('acme/api', 'todo'), repoOf('acme/docs', 'todo'), repoOf('acme/landing', 'ninguno', { role: 'ninguno' })],
    },
    { login: 'carla-pm', admin: false, envAdmin: false, role: null, desplegar: false, repos: CONTOSO_REPOS.map((r) => repoOf(r, 'lectura')) },
  ],
};
const ACCOUNTS = {
  cuentas: [
    {
      account: 'acme',
      claudeConfigDir: '/claude/acme',
      repos: ['acme/tienda'],
      plan: { id: 'max5', name: 'Max 5×', priceUsd: 100 },
      usage: null,
      quota: null,
      tokenSet: false,
    },
  ],
};

// Integraciones (#501): GitHub for code, no issues chosen yet, one Claude account.
const INTEGRATIONS = {
  db: true,
  ready: false,
  missing: ['issues'],
  key: true,
  personal: false,
  code: {
    name: 'GitHub',
    integration: 'github',
    credential: true,
    github: { ok: true, login: 'ronin-bot', rate: { remaining: 4900, limit: 5000, resetAt: '2099-11-15T19:00:00Z' } },
    repos: ['acme/tienda', 'acme/web'],
  },
  issues: null,
  options: { github: true },
  mail: { user: 'ronin@example.com', password: true },
};
const CHOSEN = {
  ...INTEGRATIONS,
  ready: true,
  missing: [],
  issues: { name: 'GitHub', integration: 'github', sameAsCode: true, repos: INTEGRATIONS.code.repos },
};

// Workspaces (#501): the default with one repo, Contoso with the other and still without issues.
const WORKSPACES = {
  db: true,
  workspaces: [
    {
      slug: 'default',
      name: 'Northwind',
      repos: ['acme/tienda'],
      agents: [{ id: '7', name: 'Claude · acme', integration: 'claude', account: 'acme', default: true }],
      issues: 'GitHub',
      code: 'GitHub',
      ready: true,
      missing: [],
    },
    { slug: 'contoso', name: 'Contoso', repos: ['acme/web'], agents: [], issues: null, code: 'GitHub', ready: false, missing: ['issues', 'agent'] },
  ],
  agents: [{ id: '7', name: 'Claude · acme' }],
};

// Ajustes → Workspaces → Agente y modelos (#1137): Claude · acme with its levels, one exception of ronin's.
const MODELS_PAGE = {
  slug: 'default',
  name: 'Northwind',
  level: 'balanced',
  agents: [
    {
      id: '7',
      name: 'Claude · acme',
      integration: 'claude',
      account: 'acme',
      default: true,
      levels: { fast: { model: 'haiku' }, balanced: { model: 'sonnet', effort: 'medium' }, advanced: { model: 'opus', effort: 'high' } },
      missing: [],
    },
  ],
  exceptions: [{ task: 'chat', integration: 'claude', level: 'balanced', ronin: true }],
  tasks: ['chat', 'fix-issue', 'review-pr'],
};

// Ajustes → Workspaces → Skills (#739): one skill, and an instruction for every run.
const SKILLS = {
  all: { skill: '*', versions: [{ workspace: 'contoso', skill: '*', version: 1, text: 'Responde corto.', by: 'ana-dev', at: new Date().toISOString() }] },
  flows: [
    {
      flow: 'Pedidos del portal',
      skills: [{ name: 'read-request', description: 'Lee un pedido del portal.', body: '# Un pedido del portal', tasks: ['portal-request'], versions: [] }],
    },
  ],
};

// Ajustes → Workspaces → Autonomía (#739): one app, its four scopes.
const scope = (scope: string, level: string, ceiling: string, extra = {}) => ({ scope, level, ceiling, tacitHours: 24, cases: 0, ready: false, ...extra });
const AUTONOMY = {
  tacitHours: { default: 24, min: 1, max: 168 },
  repos: [
    {
      repo: 'contoso/contoso',
      apps: [
        {
          app: 'backoffice',
          scopes: [
            scope('A1', 'shadow', 'free', { cases: 15, ready: true, since: new Date().toISOString(), by: 'ana-dev', why: 'para medir' }),
            scope('A2', 'review', 'free'),
            scope('A3', 'tacit', 'tacit'),
            scope('A4', 'review', 'review'),
          ],
        },
      ],
    },
  ],
};

let who: 'admin' | 'member' = 'admin';
let branch: RepoBranch;
const calls: Array<{ path: string; body: unknown }> = [];
beforeEach(() => {
  calls.length = 0;
  branch = { branch: 'develop', main: 'develop', found: true };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      const path = url.pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'POST') calls.push({ path: path + url.search, body });
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/programs') return json({ programs: [] });
      if (path === '/api/settings') return json(PAGE[who]);
      if (path === '/api/settings/profile') return json({ perfil: {} });
      if (path === '/api/settings/values') return json({ setting: { ...PAGE.admin.valores.find((s) => s.key === 'portal.dailyLimit'), value: body.value } });
      if (path === '/api/settings/users/beto-qa') return json(USER);
      if (path === '/api/settings/accounts') return json(ACCOUNTS);
      if (path === '/api/settings/integrations') return json(INTEGRATIONS);
      if (path === '/api/settings/workspaces') return json(WORKSPACES);
      if (path === '/api/settings/workspaces/contoso/skills')
        return json(
          body ? { ...SKILLS, all: { skill: '*', versions: [{ ...SKILLS.all.versions[0], version: 2, text: body.text }, ...SKILLS.all.versions] } } : SKILLS,
        );
      if (path.startsWith('/api/settings/workspaces/contoso/access')) return json(ACCESS);
      if (path.startsWith('/api/settings/workspaces/default/models')) return json(MODELS_PAGE);
      if (path === '/api/settings/workspaces/contoso/autonomy') return json(AUTONOMY);
      if (path === '/api/settings/workspaces/contoso/repos/add')
        return json({
          ...WORKSPACES,
          added: { repo: body.repo, back: false, path: `/repos/${body.repo}/repo`, branch: body.branch ?? 'develop', main: 'develop' },
        });
      if (path === '/api/settings/workspaces/contoso/repos/branches') return json({ branches: { 'acme/web': branch } });
      if (path.startsWith('/api/settings/workspaces/')) return json(WORKSPACES);
      if (path === '/api/settings/integrations/issues/github') return json(CHOSEN);
      if (path === '/api/settings/integrations/issues/remove') return json(INTEGRATIONS);
      if (path === '/api/settings/integrations/code/token') return json(INTEGRATIONS);
      if (path === '/api/settings/connections') return json({ webhookSecret: true, connectionsKey: false, sessions: { dashboard: true, portal: false } });
      if (path === '/api/settings/accounts/acme/token') return json({ cuenta: { ...ACCOUNTS.cuentas[0], tokenSet: true } });
      if (path === '/api/settings/accounts/acme/token/remove') return json({ cuenta: { ...ACCOUNTS.cuentas[0], tokenSet: false } });
      return json({ ok: true });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = (view: Partial<SettingsView>, access?: Snapshot['access']) => {
  // Where the shell routed Ajustes.
  Object.assign(
    S.aj,
    { sec: 'perfil', login: null, repo: null, cuenta: null, f: null, integration: null, workspace: null },
    {
      sec: view.section,
      login: view.login ?? null,
      repo: view.repo ?? null,
      cuenta: view.account ?? null,
      f: view.filter ?? null,
      integration: view.integration ?? null,
      workspace: view.workspace ?? null,
    },
  );
  return showPage(<Settings />, { snap: testSnapshot({ repos: ['acme/tienda', 'acme/web'], ...(access && { access }) }) }).shell;
};

describe('Ajustes, in React', () => {
  it('shows a member their own profile, and their notifications off without an email', async () => {
    who = 'member';
    show({ section: 'perfil' });
    expect(await screen.findByText('Miembro')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Perfil' })).toBeTruthy();
    cleanup();
    show({ section: 'notificaciones' });
    expect(await screen.findByText('Sin correo.')).toBeTruthy();
    expect(screen.getAllByRole('switch').every((s) => (s as HTMLButtonElement).disabled)).toBe(true);
  });

  // #1078: what the right column told of the session.
  it('says in the profile which repos the session sees and with what role, or that an admin sees them all', async () => {
    who = 'member';
    show({ section: 'perfil' }, { admin: false, repos: [{ repo: 'acme/web', role: 'lectura' }] } as unknown as Snapshot['access']);
    const member = (await screen.findByRole('heading', { name: 'Tu acceso' })).parentElement!.textContent;
    cleanup();

    show({ section: 'perfil' });
    const admin = (await screen.findByRole('heading', { name: 'Tu acceso' })).parentElement!.textContent;

    expect(member).toContain('acme/webLectura');
    expect(admin).toContain('Todos los repositorios');
  });

  // #713: who they are in Linear, by workspace, with what they chose before in one of its repos.
  it("shows who they are in each workspace's Linear team, and saves it by the workspace", async () => {
    who = 'member';
    const linear = [
      {
        key: 'contoso',
        name: 'Contoso',
        repos: ['acme/web'],
        team: 'SAN',
        workspace: 'contoso-org',
        people: [
          { id: 'u1', name: 'Ana' },
          { id: 'u2', name: 'Beto' },
        ],
      },
    ];
    Object.assign(PAGE.member, { linear, perfil: { linear: { 'acme/web': { id: 'u2', name: 'Beto' } } } });
    try {
      const shell = show({ section: 'perfil' });

      const select = (await screen.findByLabelText('Tu usuario en SAN')) as HTMLSelectElement;
      expect(select.value).toBe('u2');
      expect(screen.getByText('contoso-org · equipo SAN')).toBeTruthy();
      fireEvent.change(select, { target: { value: 'u1' } });

      await waitFor(() => expect(shell.toast).toHaveBeenCalled());
      expect(calls).toEqual([{ path: '/api/settings/profile', body: { linear: { key: 'contoso', id: 'u1' } } }]);
    } finally {
      Object.assign(PAGE.member, { linear: [], perfil: {} });
    }
  });

  // #1371: and in JIRA, what they delegate is assigned to that account.
  it("shows who they are in each workspace's JIRA project, and saves it", async () => {
    who = 'member';
    const jira = [
      { key: 'contoso', name: 'Contoso', repos: ['acme/web'], team: 'APP', workspace: 'contoso.atlassian.net', people: [{ id: 'a1', name: 'Ana' }] },
    ];
    Object.assign(PAGE.member, { jira });
    try {
      const shell = show({ section: 'perfil' });

      const select = (await screen.findByLabelText('Tu usuario en APP')) as HTMLSelectElement;
      const before = select.value;
      fireEvent.change(select, { target: { value: 'a1' } });

      await waitFor(() => expect(shell.toast).toHaveBeenCalled());
      expect(before).toBe('');
      expect(screen.getByText('contoso.atlassian.net · proyecto APP')).toBeTruthy();
      expect(calls).toEqual([{ path: '/api/settings/profile', body: { jira: { key: 'contoso', id: 'a1' } } }]);
    } finally {
      Object.assign(PAGE.member, { jira: [] });
    }
  });

  it('saves a value when its field is left, with the same body app.js sent', async () => {
    who = 'admin';
    const shell = show({ section: 'general' });
    const input = await screen.findByLabelText('Pedidos por día');
    fireEvent.change(input, { target: { value: '9' } });
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado. Vale desde ahora.'));
    expect(calls).toEqual([{ path: '/api/settings/values', body: { key: 'portal.dailyLimit', value: 9 } }]);
    fireEvent.click(screen.getByText('Volver al de por defecto'));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].body).toEqual({ key: 'portal.dailyLimit', value: null });
  });

  it('turns Métricas on, off by default, among what is experimental', async () => {
    // Arrange
    who = 'admin';
    show({ section: 'general' });
    const metrics = await screen.findByRole('switch', { name: 'Métricas' });

    // Act
    fireEvent.click(metrics);

    // Assert
    expect(metrics.getAttribute('aria-checked')).toBe('false');
    expect(metrics.closest('section')?.querySelector('h2')?.textContent).toBe('Experimental');
    await waitFor(() => expect(calls).toEqual([{ path: '/api/settings/values', body: { key: 'metrics.enabled', value: true } }]));
  });

  it('shows one of the team with their role in each workspace, changes one, opens its Acceso and takes them off the list', async () => {
    who = 'admin';
    const shell = show({ section: 'usuarios', login: 'beto-qa' });
    expect(await screen.findByRole('heading', { name: 'Beto QA' })).toBeTruthy();
    expect(screen.getByText('@beto-qa')).toBeTruthy();
    expect(screen.getByText('1 repositorio con su propio rol')).toBeTruthy();
    expect((screen.getByLabelText('Rol de Beto QA en Northwind') as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('option', { name: 'Todo · por defecto' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Rol de Beto QA en Contoso'), { target: { value: 'reuniones' } });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ path: '/api/settings/workspaces/contoso/access', body: { login: 'beto-qa', role: 'reuniones' } });
    fireEvent.click(document.querySelector('[data-ajuwsopen="contoso"]')!);
    expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'contoso/acceso');
    fireEvent.click(screen.getByText('Quitar de la lista'));
    await waitFor(() => expect(shell.openSettings).toHaveBeenCalledWith('usuarios'));
    expect(calls[1].path).toBe('/api/settings/users/beto-qa/remove');
  });

  // #508: the account's state in the quota registry.
  it('says until when an account is out of quota, and which window ran out', async () => {
    who = 'admin';
    const out = {
      ...ACCOUNTS.cuentas[0],
      usage: { measuredAt: '2026-10-20T10:00:00Z' },
      quota: { state: 'exhausted', resetAt: '2099-10-27T10:00:00Z', window: 'seven_day' },
    };
    vi.mocked(fetch).mockImplementation(async (input) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/programs') return json({ programs: [] });
      if (path === '/api/settings/integrations') return json(INTEGRATIONS);
      if (path === '/api/settings/workspaces') return json(WORKSPACES);
      if (path.startsWith('/api/settings/workspaces/contoso/access')) return json(ACCESS);
      if (path.startsWith('/api/settings/workspaces/default/models')) return json(MODELS_PAGE);
      return json(path === '/api/settings/accounts' ? { ...ACCOUNTS, cuentas: [out] } : PAGE.admin);
    });

    show({ section: 'workspaces', workspace: 'default', integration: 'claude' });

    expect(await screen.findByText(/^Sin cuota hasta/)).toBeTruthy();
    expect(screen.getByText(/se agotó la semana/)).toBeTruthy();
  });

  // #906: a limit reset outside ronin, seen by the smallest run on the account.
  it('asks the quota of an account out of it again, and says what the probe found', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    who = 'admin';
    const askedAt = '2026-12-08T03:30:00.000Z';
    const out = { ...ACCOUNTS.cuentas[0], usage: { measuredAt: '2026-12-08T01:00:00Z' }, quota: { state: 'exhausted', resetAt: '2099-10-27T10:00:00Z' } };
    const back = { ...out, usage: { measuredAt: '2026-12-08T03:30:05Z', probe: { at: '2026-12-08T03:30:05.000Z', outcome: 'available' } }, quota: null };
    let probed = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/programs') return json({ programs: [] });
      if (init?.method === 'POST') calls.push({ path, body: undefined });
      if (path === '/api/settings/accounts/acme/quota/probe') {
        probed = true;
        return json({ askedAt });
      }
      if (path === '/api/settings/integrations') return json(INTEGRATIONS);
      if (path === '/api/settings/workspaces') return json(WORKSPACES);
      if (path.startsWith('/api/settings/workspaces/contoso/access')) return json(ACCESS);
      if (path.startsWith('/api/settings/workspaces/default/models')) return json(MODELS_PAGE);
      return json(path === '/api/settings/accounts' ? { ...ACCOUNTS, cuentas: [probed ? back : out] } : PAGE.admin);
    });
    const shell = show({ section: 'workspaces', workspace: 'default', integration: 'claude' });

    fireEvent.click(await screen.findByRole('button', { name: 'Volver a probar' }));
    expect(await screen.findByRole('button', { name: 'Probando…' })).toBeTruthy();
    await vi.advanceTimersByTimeAsync(3_000);

    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('acme tiene cuota otra vez.'));
    expect(calls).toEqual([{ path: '/api/settings/accounts/acme/quota/probe', body: undefined }]);
    expect(screen.queryByRole('button', { name: 'Volver a probar' })).toBeNull();
    expect(screen.queryByText(/^Sin cuota hasta/)).toBeNull();
  });

  // #713: a workspace's Claude is its token: paste it, or take the account out.
  it("connects the workspace's Claude with a token, never shows it, and has only Quitar once connected", async () => {
    who = 'admin';
    const shell = show({ section: 'workspaces', workspace: 'default', integration: 'claude' });
    expect(await screen.findByText('Sin token: no corre tareas hasta que pegues el suyo.')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Claude · acme en/ })).toBeNull();

    fireEvent.change(screen.getByLabelText('Token de Claude'), { target: { value: ' sk-ant-oat01-inventado ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado: Northwind queda conectado a Claude.'));
    expect(calls).toEqual([{ path: '/api/settings/workspaces/default/claude', body: { token: 'sk-ant-oat01-inventado' } }]);
    cleanup();

    ACCOUNTS.cuentas[0].tokenSet = true;
    try {
      show({ section: 'workspaces', workspace: 'default', integration: 'claude' });
      expect(await screen.findByText(/corre las tareas de sus repositorios/)).toBeTruthy();
      expect(screen.queryByLabelText('Token de Claude')).toBeNull();
      expect(screen.queryByLabelText('Token de acme')).toBeNull();
      fireEvent.click(document.querySelector('[data-intclauderemove]')!);
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(calls[1].path).toBe('/api/settings/workspaces/default/claude/remove');
    } finally {
      ACCOUNTS.cuentas[0].tokenSet = false;
    }
  });

  it('never sends what the browser fills in a token field: only Conectar does', async () => {
    // Arrange: a password manager fills every password field that shows up, as a person would change it.
    const fill = () => {
      for (const el of document.querySelectorAll<HTMLInputElement>('input[type="password"]:not([data-filled])')) {
        el.dataset.filled = '';
        fireEvent.change(el, { target: { value: 'la-del-tablero' } });
      }
    };
    const manager = new MutationObserver(fill);
    manager.observe(document.body, { childList: true, subtree: true });

    // Act
    show({ section: 'perfil' });
    const field = await screen.findByLabelText('Token de tu cuenta de GitHub');
    await new Promise((resolve) => setTimeout(resolve, 100));
    manager.disconnect();
    const filled = calls.length;
    fireEvent.change(field, { target: { value: ' github_pat_inventado ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
    await waitFor(() => expect(calls).not.toHaveLength(0));

    // Assert
    expect(filled).toBe(0);
    expect(calls).toEqual([{ path: '/api/settings/my-accounts/github', body: { token: 'github_pat_inventado' } }]);
  });

  describe('Workspaces (#501)', () => {
    it('lists each with its repos and whether it takes work, and creates one with a slug from its name', async () => {
      who = 'admin';
      const shell = show({ section: 'workspaces' });
      expect((await screen.findByText('Contoso')).closest('a')!.textContent).toContain('○ Falta elegir la integración de issues y conectar un agente');
      expect(document.querySelector('[data-ajworkspace="default"]')!.textContent).toContain('● Toma trabajo');

      fireEvent.change(screen.getByLabelText('Nombre del workspace'), { target: { value: 'Equipo Ñandú' } });
      fireEvent.click(screen.getByText('Crear workspace'));

      await waitFor(() => expect(calls).toEqual([{ path: '/api/settings/workspaces', body: { name: 'Equipo Ñandú', slug: 'equipo-nandu' } }]));
      expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'equipo-nandu');
    });

    it('adds a new repo, where to clone it too when the server has no folder for them, and takes one out (#662)', async () => {
      who = 'admin';
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      // On the workspace's code integration's page.
      const shell = show({ section: 'workspaces', workspace: 'contoso', integration: 'github' });
      fireEvent.change(await screen.findByLabelText('Repositorio nuevo'), { target: { value: 'acme/web' } });
      fireEvent.change(screen.getByLabelText('Dónde clonarlo'), { target: { value: '/srv/repos/web' } });
      fireEvent.click(document.querySelector('[data-ajwsnew]')!);
      await waitFor(() =>
        expect(shell.toast).toHaveBeenCalledWith(expect.stringContaining('Listo: acme/web está en Contoso. Se está clonando en /repos/acme/web/repo')),
      );
      const repo = document.querySelector('[data-ajwsremove]')!.getAttribute('data-ajwsremove');
      fireEvent.click(document.querySelector('[data-ajwsremove]')!);

      await waitFor(() => expect(calls).toHaveLength(2));
      expect(calls).toEqual([
        { path: '/api/settings/workspaces/contoso/repos/add', body: { repo: 'acme/web', path: '/srv/repos/web' } },
        { path: '/api/settings/workspaces/contoso/repos/remove', body: { repo } },
      ]);
    });

    it.each([
      [{ branch: 'develop', main: 'develop', found: true }, 'Rama principal: develop'],
      [{ branch: 'release', main: 'develop', found: true }, 'Los pull requests van contra release, no contra la principal, develop.'],
      [{ branch: 'main', main: 'develop', found: false }, 'La rama main no existe en el repositorio. La principal es develop.'],
      [{ branch: 'main', main: null, found: null }, 'Rama base: main. No se pudo comprobar en el repositorio.'],
    ])('says which branch each repo works from (#1437): %o', async (of, says) => {
      who = 'admin';
      branch = of;

      show({ section: 'workspaces', workspace: 'contoso', integration: 'github' });

      await waitFor(() => expect(document.querySelector('[data-ajwsrepo="acme/web"]')!.closest('.aj-row')!.textContent).toContain(says));
    });

    it('adds a repo with another branch than its main one, and says where its pull requests go (#1437)', async () => {
      who = 'admin';
      const shell = show({ section: 'workspaces', workspace: 'contoso', integration: 'github' });
      fireEvent.change(await screen.findByLabelText('Repositorio nuevo'), { target: { value: 'acme/api' } });
      fireEvent.change(screen.getByLabelText('Rama base'), { target: { value: 'release' } });

      fireEvent.click(document.querySelector('[data-ajwsnew]')!);

      await waitFor(() =>
        expect(shell.toast).toHaveBeenCalledWith(expect.stringContaining('Los pull requests van contra release, no contra la principal, develop.')),
      );
      expect(calls).toEqual([{ path: '/api/settings/workspaces/contoso/repos/add', body: { repo: 'acme/api', branch: 'release' } }]);
    });

    it('offers no way to move a repo between workspaces (#713), nor agents to switch on its Claude page; any can be deleted once empty', async () => {
      who = 'admin';
      show({ section: 'workspaces', workspace: 'contoso' });
      expect(await screen.findByRole('heading', { name: 'Contoso' })).toBeTruthy();
      expect((document.querySelector('[data-ajwsdelete]') as HTMLButtonElement).disabled).toBe(true);
      // Its repos are on its code integration's page.
      expect(screen.queryByLabelText('Repositorio nuevo')).toBeNull();
      cleanup();
      show({ section: 'workspaces', workspace: 'contoso', integration: 'github' });
      expect(await screen.findByLabelText('Repositorio nuevo')).toBeTruthy();
      expect(screen.queryByLabelText('Agregar un repositorio')).toBeNull();
      expect(screen.queryByLabelText('Mover acme/web a')).toBeNull();
      expect(screen.queryByText('Mover a…')).toBeNull();
      cleanup();
      show({ section: 'workspaces', workspace: 'contoso', integration: 'claude' });
      expect(await screen.findByLabelText('Token de Claude')).toBeTruthy();
      expect(screen.queryByLabelText('Claude · acme en Contoso')).toBeNull();
      cleanup();
      show({ section: 'workspaces', workspace: 'default' });
      expect(await screen.findByRole('heading', { name: 'Northwind' })).toBeTruthy();
      // #662: the first one isn't special: with its repos, it waits for them to go.
      expect(screen.getByText('Borrar el workspace')).toBeTruthy();
    });

    // #713: the workspace's agent runs its repos' tasks, with its model.
    it('sets the level of its tasks, and adds an exception, on its Agente y modelos page (#1137)', async () => {
      // Arrange
      who = 'admin';
      show({ section: 'workspaces', workspace: 'default', integration: 'modelos' });
      const level = await screen.findByRole('group', { name: 'Nivel por defecto de Northwind' });

      // Act
      fireEvent.click(within(level).getByRole('button', { name: 'Avanzado' }));
      fireEvent.change(screen.getByLabelText('Buscar en el catálogo de tareas'), { target: { value: 'fix' } });
      fireEvent.click(screen.getByRole('button', { name: 'Elegir' }));
      fireEvent.change(screen.getByLabelText('Nivel'), { target: { value: 'fast' } });
      fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));

      // Assert
      expect(screen.getByText(/Hoy es Equilibrado · sonnet · medium/)).toBeTruthy();
      expect(document.querySelector('[data-ajexception="chat|claude"]')!.textContent).toContain('de fábrica');
      await waitFor(() =>
        expect(calls).toEqual([
          { path: '/api/settings/workspaces/default/models', body: { level: 'advanced' } },
          { path: '/api/settings/workspaces/default/models/task', body: { task: 'fix-issue', integration: 'claude', level: 'fast' } },
        ]),
      );
    });

    // #1019: the models the account has, read without spending quota, and Actualizar.
    it("offers the account's models on its Claude page, warns of one saved it no longer has, and asks them again", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      who = 'admin';
      const askedAt = '2026-12-14T10:00:00.000Z';
      const models = [
        { value: 'opus', name: 'Opus 9', default: true, efforts: ['low', 'high'] },
        { value: 'claude-opus-8', name: 'Opus 8', older: true, efforts: ['low'] },
      ];
      const read = { integration: 'claude', account: 'acme', models, measuredAt: '2026-12-14T09:00:00.000Z', triedAt: '2026-12-14T09:00:00.000Z', error: null };
      const again = { ...read, measuredAt: '2026-12-14T10:00:03.000Z', triedAt: '2026-12-14T10:00:03.000Z' };
      let asked = false;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'http://x').pathname;
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (path === '/api/programs') return json({ programs: [] });
        if (init?.method === 'POST') calls.push({ path, body: undefined });
        if (path === '/api/settings/models/claude/acme') {
          asked = true;
          return json({ askedAt });
        }
        if (path === '/api/settings/models') return json({ lists: [asked ? again : read] });
        if (path === '/api/settings/integrations') return json(INTEGRATIONS);
        if (path === '/api/settings/workspaces') return json(WORKSPACES);
        if (path === '/api/settings/workspaces/default/models') return json(MODELS_PAGE);
        if (path === '/api/settings/accounts') return json(ACCOUNTS);
        return json(PAGE.admin);
      });
      const shell = show({ section: 'workspaces', workspace: 'default', integration: 'claude' });

      const advanced = (await screen.findByLabelText('Modelo de Avanzado con Claude')) as HTMLSelectElement;
      await waitFor(() => expect([...advanced.options].map((o) => o.textContent)).toEqual(['Elegir un modelo', 'opus · Opus 9', 'Opus 8']));
      expect(advanced.querySelector('optgroup')!.label).toBe('Modelos anteriores');
      expect(screen.getByText(/en la cuenta, según/).textContent).toBe(
        'haiku, sonnet ya no están en la cuenta, según Claude: las tareas de su nivel esperan hasta que elijas otro modelo. Las demás siguen.',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
      expect(await screen.findByText('Preguntándole a Claude, sin gastar cuota…')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3_000);

      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Listo: 2 modelos de acme.'));
      expect(calls).toEqual([{ path: '/api/settings/models/claude/acme', body: undefined }]);
    });

    it('shows each skill with its text, and saves the workspace’s instructions as a new version (#739)', async () => {
      who = 'admin';
      show({ section: 'workspaces', workspace: 'contoso', integration: 'skills' });

      const all = (await screen.findByLabelText('Indicaciones para todas las corridas')) as HTMLTextAreaElement;
      expect(all.value).toBe('Responde corto.');
      expect(screen.getByText('read-request')).toBeTruthy();
      expect(screen.getByText('La usan: portal-request.')).toBeTruthy();
      fireEvent.change(all, { target: { value: 'Responde corto y en español.' } });
      fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[0]);

      await waitFor(() =>
        expect(calls).toEqual([{ path: '/api/settings/workspaces/contoso/skills', body: { skill: '*', text: 'Responde corto y en español.' } }]),
      );
      await waitFor(() => expect(document.querySelector('.aj-skill-hist summary')?.textContent).toMatch(/^2 versiones · la última de ana-dev/));
    });

    it('sets each scope’s level up to its ceiling, next to whether Métricas says it’s ready (#739)', async () => {
      who = 'admin';
      const shell = show({ section: 'workspaces', workspace: 'contoso', integration: 'autonomia' });

      const a1 = (await screen.findByLabelText('Nivel de backoffice, Menor')) as HTMLSelectElement;
      const a3 = screen.getByLabelText('Nivel de backoffice, Estructural') as HTMLSelectElement;
      const a4 = screen.getByLabelText('Nivel de backoffice, Del equipo') as HTMLSelectElement;
      expect(a1.value).toBe('shadow');
      expect([...a3.options].map((o) => o.value)).toEqual(['review', 'shadow', 'tacit']);
      expect(a4.disabled).toBe(true);
      expect(screen.getByText('Listo para subir')).toBeTruthy();
      expect(screen.queryByLabelText('Horas de espera de backoffice, Menor')).toBeNull();
      const hours = screen.getByLabelText('Horas de espera de backoffice, Estructural') as HTMLInputElement;
      expect(hours.value).toBe('24');
      fireEvent.change(a1, { target: { value: 'tacit' } });

      await waitFor(() =>
        expect(calls).toEqual([
          { path: '/api/settings/workspaces/contoso/autonomy', body: { repo: 'contoso/contoso', app: 'backoffice', scope: 'A1', level: 'tacit' } },
        ]),
      );
      await waitFor(() => expect((screen.getByLabelText('Horas de espera de backoffice, Estructural') as HTMLInputElement).disabled).toBe(false));
      calls.length = 0;
      fireEvent.change(screen.getByLabelText('Horas de espera de backoffice, Estructural'), { target: { value: '6' } });

      await waitFor(() =>
        expect(calls).toEqual([
          { path: '/api/settings/workspaces/contoso/autonomy', body: { repo: 'contoso/contoso', app: 'backoffice', scope: 'A3', tacitHours: 6 } },
        ]),
      );
      fireEvent.click(screen.getByText('Métricas → Autonomía'));
      expect(shell.openMetrics).toHaveBeenCalledWith('autonomia');
    });

    // #713: who works in the workspace, a role each for all its repos, and a repo's own.
    it("shows its tabs, and in Acceso each one's role, the repos they see and, opened, a repo's own", async () => {
      who = 'admin';
      const shell = show({ section: 'workspaces', workspace: 'contoso', integration: 'acceso' });

      expect(await screen.findByLabelText('Rol de Beto QA')).toBeTruthy();
      expect(screen.getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
        ['General', 'false'],
        ['Acceso', 'true'],
        ['Agente y modelos', 'false'],
        ['Runners', 'false'],
        ['Skills', 'false'],
        ['Autonomía', 'false'],
      ]);
      expect(screen.queryByLabelText('Rol de ana-dev')).toBeNull();
      expect((screen.getByLabelText('Rol de carla-pm') as HTMLSelectElement).value).toBe('');
      expect(screen.getAllByRole('option', { name: 'Lectura · por defecto' })).toHaveLength(2);
      // Beto sees web, api and docs (#834: GitHub no longer counts), and landing is his to none.
      const beto = document.querySelector('[data-ajaccess="beto-qa"]')!;
      expect(beto.querySelector('.aj-names')!.textContent).toBe('webapi+1docs');
      expect(beto.textContent).toContain('1 excepción');
      expect(beto.textContent).not.toContain('GitHub');
      expect(document.querySelector('[data-ajaccess="ana-dev"] .aj-more')!.getAttribute('aria-label')).toBe('2 más: docs, landing');

      fireEvent.change(screen.getByLabelText('Rol por defecto'), { target: { value: 'ninguno' } });
      fireEvent.click(screen.getByLabelText('Ver los repositorios de Beto QA'));
      const own = screen.getByLabelText('Rol de Beto QA en acme/landing') as HTMLSelectElement;
      expect(own.value).toBe('ninguno');
      expect((screen.getByLabelText('Rol de Beto QA en acme/docs') as HTMLSelectElement).disabled).toBe(false);
      fireEvent.change(own, { target: { value: '' } });
      fireEvent.click(screen.getByLabelText('Beto QA despliega en Contoso'));

      await waitFor(() => expect(calls).toHaveLength(3));
      expect(calls).toEqual([
        { path: '/api/settings/workspaces/contoso/access/default', body: { role: 'ninguno' } },
        { path: '/api/settings/workspaces/contoso/access/repo', body: { login: 'beto-qa', repo: 'acme/landing', role: null } },
        { path: '/api/settings/workspaces/contoso/access', body: { login: 'beto-qa', desplegar: true } },
      ]);
      fireEvent.click(screen.getByRole('tab', { name: 'General' }));
      expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'contoso');
    });
  });

  describe('Integraciones (#501)', () => {
    it("shows the workspace's roles with their integrations as cards, and a card opens its page in the workspace", async () => {
      who = 'admin';
      const shell = show({ section: 'workspaces', workspace: 'default' });
      await screen.findByText('Falta elegir la integración de issues', { exact: false });

      const role = (name: string) => document.querySelector(`[data-role="${name}"] h2`)!.textContent;
      const card = (id: string) => document.querySelector(`[data-intcard="${id}"]`)!;
      expect([role('Issues'), role('Código'), role('Agentes')]).toEqual(['Issues Falta conectar', 'Código ● Configurado', 'Agentes ● Configurado']);
      expect(document.querySelector('[data-role="Avisos"]')).toBeNull();
      expect(card('issues:github').textContent).toContain('Disponible');
      expect(card('code:github').textContent).toContain('● Conectado');
      expect(card('issues:jira').textContent).toContain('Disponible');
      expect(card('code:gitlab').textContent).toContain('Próximamente');
      expect(card('code:gitlab').tagName).toBe('DIV');

      fireEvent.click(card('issues:github'));

      expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/github');
    });

    it("counts on the Claude card only the workspace's own agents with a token, not another workspace's", async () => {
      who = 'admin';
      ACCOUNTS.cuentas[0].tokenSet = true;
      try {
        show({ section: 'workspaces', workspace: 'default' });
        await screen.findByText('Falta elegir la integración de issues', { exact: false });
        const mine = document.querySelector('[data-intcard="agent:claude"]')!.textContent;
        cleanup();

        show({ section: 'workspaces', workspace: 'contoso' });
        await waitFor(() => expect(document.querySelector('[data-intcard="agent:claude"]')).toBeTruthy());
        const other = document.querySelector('[data-intcard="agent:claude"]')!.textContent;

        expect(mine).toContain('● 1 conectada');
        expect(other).toContain('Falta conectar');
      } finally {
        ACCOUNTS.cuentas[0].tokenSet = false;
      }
    });

    it('on the GitHub page, says what ronin still needs, and chooses GitHub Issues by hand', async () => {
      who = 'admin';
      const shell = show({ section: 'workspaces', workspace: 'default', integration: 'github' });
      expect(await screen.findByText('Sin usar')).toBeTruthy();
      expect(screen.getByText(/Falta elegir la integración de issues\./)).toBeTruthy();
      expect(screen.getByText('4900 de 5000'.replace('4900', (4900).toLocaleString('es')).replace('5000', (5000).toLocaleString('es')))).toBeTruthy();

      fireEvent.click(screen.getByText('Usar GitHub Issues'));

      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Listo: los issues son los de GitHub Issues. Se toma trabajo desde el próximo tick.'));
      expect(calls).toEqual([{ path: '/api/settings/integrations/issues/github?workspace=default', body: {} }]);
      expect(await screen.findByText('● En uso')).toBeTruthy();
      expect(screen.queryByText(/Falta elegir la integración de issues/)).toBeNull();
    });

    // #610: with a token or an App, only what there is and how to take it away; with none, both ways.
    it('offers to take the token away, and then both ways: a GitHub App or a token, kept without showing it', async () => {
      who = 'admin';
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const empty = { ...INTEGRATIONS, code: { ...INTEGRATIONS.code, credential: false, github: null } };
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(String(input), 'http://x');
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/programs') return json({ programs: [] });
        if (init?.method === 'POST') calls.push({ path: url.pathname + url.search, body: init.body ? JSON.parse(String(init.body)) : {} });
        if (url.pathname === '/api/settings/integrations/code/remove') return json(empty);
        if (url.pathname === '/api/settings/integrations/code/token') return json(INTEGRATIONS);
        if (url.pathname === '/api/settings/integrations') return json(INTEGRATIONS);
        if (url.pathname === '/api/settings/workspaces') return json(WORKSPACES);
        return json(url.pathname === '/api/settings/accounts' ? ACCOUNTS : PAGE.admin);
      });
      const shell = show({ section: 'workspaces', workspace: 'default', integration: 'github' });
      fireEvent.click(await screen.findByText('Quitar el token'));
      expect(screen.queryByText('Crear una GitHub App')).toBeNull();

      await waitFor(() => expect(screen.getByText('Crear una GitHub App')).toBeTruthy());
      fireEvent.change(screen.getByLabelText('Token de GitHub'), { target: { value: ' github_pat_inventado ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado: el código va con el token de ronin-bot desde ahora.'));
      expect(calls).toEqual([
        { path: '/api/settings/integrations/code/remove?workspace=default', body: {} },
        { path: '/api/settings/integrations/code/token?workspace=default', body: { token: 'github_pat_inventado' } },
      ]);
    });

    it('in personal mode, offers both ways too, and the App without a public address (#1393)', async () => {
      who = 'admin';
      vi.mocked(fetch).mockImplementation(async (input) => {
        const path = new URL(String(input), 'http://x').pathname;
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (path === '/api/programs') return json({ programs: [] });
        if (path === '/api/settings/workspaces') return json(WORKSPACES);
        if (path.startsWith('/api/settings/workspaces/contoso/access')) return json(ACCESS);
        if (path.startsWith('/api/settings/workspaces/default/models')) return json(MODELS_PAGE);
        return json(
          path === '/api/settings/integrations'
            ? { ...INTEGRATIONS, personal: true, webhooks: false, code: { ...INTEGRATIONS.code, credential: false, github: null } }
            : path === '/api/settings/accounts'
              ? ACCOUNTS
              : PAGE.admin,
        );
      });

      show({ section: 'workspaces', workspace: 'default', integration: 'github' });

      fireEvent.click(await screen.findByText('Crear una GitHub App'));

      expect(screen.getByLabelText('Token de GitHub')).toBeTruthy();
      expect((screen.getByLabelText(/Nombre de la App/) as HTMLInputElement).value).toMatch(/^ronin-.+/);
      expect(screen.queryByText('Dirección pública de la instalación')).toBeNull();
      expect((screen.getByText('Crear la App en GitHub') as HTMLButtonElement).disabled).toBe(false);
    });

    it('connects Linear with a key, chooses the workspace team, and then uses it for the issues', async () => {
      who = 'admin';
      const connection = {
        id: '9',
        name: 'Linear · Northwind',
        credential: true,
        apiKeyEnv: null,
        check: { ok: true, user: 'Ana', org: { name: 'Northwind', urlKey: 'northwind' }, teams: [{ id: 't-eng', key: 'ENG', name: 'Ingeniería' }] },
      };
      const linear = { connections: [connection] as unknown[], scope: null, suggested: null };
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(String(input), 'http://x');
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/programs') return json({ programs: [] });
        if (init?.method === 'POST') calls.push({ path: url.pathname + url.search, body: init.body ? JSON.parse(String(init.body)) : {} });
        // The workspace's connection comes with its key (#713), and goes with Quitar.
        if (url.pathname.endsWith('/linear/key')) linear.connections = [connection];
        if (url.pathname.endsWith('/linear/remove')) linear.connections = [];
        if (url.pathname.startsWith('/api/settings/integrations')) return json({ ...INTEGRATIONS, linear });
        if (url.pathname === '/api/settings/workspaces') return json(WORKSPACES);
        return json(url.pathname === '/api/settings/accounts' ? ACCOUNTS : PAGE.admin);
      });
      const shell = show({ section: 'workspaces', workspace: 'default' });
      expect((await screen.findByText('Linear')).closest('a')!.textContent).toContain('Falta el equipo');
      fireEvent.click(document.querySelector('[data-intcard="issues:linear"]')!);
      expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/linear');
      cleanup();

      linear.connections = [];
      show({ section: 'workspaces', workspace: 'contoso', integration: 'linear' });
      expect(screen.queryByText('Otra organización')).toBeNull();
      fireEvent.change(await screen.findByLabelText('API key de Linear'), { target: { value: ' lin_api_inventada ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
      await waitFor(() => expect(calls).toHaveLength(1));
      // Connected: its organization and Quitar, never a field to paste another key.
      expect(await screen.findByText('Northwind')).toBeTruthy();
      expect(screen.queryByLabelText('API key de Linear')).toBeNull();
      fireEvent.change(screen.getByLabelText('Equipo de Linear'), { target: { value: 't-eng' } });
      await waitFor(() => expect(calls).toHaveLength(2));
      fireEvent.click(document.querySelector('[data-intlinearremove]')!);

      await waitFor(() => expect(calls).toHaveLength(3));
      expect(calls).toEqual([
        { path: '/api/settings/integrations/linear/key?workspace=contoso', body: { key: 'lin_api_inventada' } },
        { path: '/api/settings/integrations/linear/team?workspace=contoso', body: { connection: '9', team: 't-eng' } },
        { path: '/api/settings/integrations/linear/remove?workspace=contoso', body: {} },
      ]);
      expect(await screen.findByLabelText('API key de Linear')).toBeTruthy();
      linear.connections = [connection];
      const use = screen.getByText('Usar Linear para los issues').closest('.aj-row')!;
      expect(use.textContent).toContain('Hace falta conectar Linear y elegir el equipo');
      expect(use.querySelector<HTMLButtonElement>('[data-intlinearissues]')!.disabled).toBe(true);
      cleanup();

      // #501, B6c: with its team, the workspace's issues are Linear's by someone's choice.
      resetShell();
      calls.length = 0;
      linear.scope = { connectionId: '9', teamId: 't-eng', teamKey: 'ENG', teamName: 'Ingeniería' } as never;
      const before = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const response = await before(input, init);
        if (!new URL(String(input), 'http://x').pathname.startsWith('/api/settings/integrations')) return response;
        return new Response(JSON.stringify({ ...(await response.json()), issues: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      show({ section: 'workspaces', workspace: 'contoso', integration: 'linear' });
      fireEvent.click(await screen.findByText('Usar Linear'));
      await waitFor(() => expect(calls).toEqual([{ path: '/api/settings/integrations/issues/linear?workspace=contoso', body: {} }]));
    });

    it('connects JIRA with its site, e-mail and token, chooses the project, and then uses it for the issues', async () => {
      who = 'admin';
      const connection = {
        id: '11',
        name: 'JIRA · northwind',
        site: 'https://northwind.atlassian.net',
        credential: true,
        check: { ok: true, account: { id: 'acc-ana', name: 'Ana' }, projects: [{ key: 'APP', name: 'Aplicación' }] },
      };
      const jira = { connections: [] as unknown[], scope: null as unknown };
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(String(input), 'http://x');
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/programs') return json({ programs: [] });
        if (init?.method === 'POST') calls.push({ path: url.pathname + url.search, body: init.body ? JSON.parse(String(init.body)) : {} });
        if (url.pathname.endsWith('/jira/key')) jira.connections = [connection];
        if (url.pathname.endsWith('/jira/project')) jira.scope = { connectionId: '11', projectKey: 'APP', projectName: 'Aplicación' };
        if (url.pathname.startsWith('/api/settings/integrations')) return json({ ...INTEGRATIONS, jira });
        if (url.pathname === '/api/settings/workspaces') return json(WORKSPACES);
        return json(url.pathname === '/api/settings/accounts' ? ACCOUNTS : PAGE.admin);
      });

      show({ section: 'workspaces', workspace: 'contoso', integration: 'jira' });
      fireEvent.change(await screen.findByLabelText('Sitio de JIRA'), { target: { value: 'https://northwind.atlassian.net' } });
      fireEvent.change(screen.getByLabelText('Correo de la cuenta de Atlassian'), { target: { value: 'persona@gmail.com' } });
      fireEvent.change(screen.getByLabelText('API token de JIRA'), { target: { value: 'ATATT-inventado' } });
      fireEvent.click(screen.getByText('Conectar'));
      await waitFor(() => expect(calls).toHaveLength(1));
      // Connected: its site and Quitar, never the fields again.
      expect(await screen.findByText('https://northwind.atlassian.net')).toBeTruthy();
      expect(screen.queryByLabelText('API token de JIRA')).toBeNull();
      fireEvent.change(screen.getByLabelText('Proyecto de JIRA'), { target: { value: 'Aplicación (APP)' } });
      await waitFor(() => expect(calls).toHaveLength(2));
      fireEvent.click(await screen.findByText('Usar JIRA'));

      await waitFor(() => expect(calls).toHaveLength(3));
      expect(calls).toEqual([
        {
          path: '/api/settings/integrations/jira/key?workspace=contoso',
          body: { site: 'https://northwind.atlassian.net', email: 'persona@gmail.com', token: 'ATATT-inventado' },
        },
        { path: '/api/settings/integrations/jira/project?workspace=contoso', body: { connection: '11', project: 'APP' } },
        { path: '/api/settings/integrations/issues/jira?workspace=contoso', body: {} },
      ]);
    });

    it('finds the JIRA project by its key, and leaves the field as it was for text that is no project', async () => {
      who = 'admin';
      const projects = [
        { key: 'APP', name: 'Aplicación' },
        { key: 'OPS', name: 'Operaciones' },
      ];
      const connection = { id: '11', name: 'JIRA · northwind', site: 'https://northwind.atlassian.net', credential: true, check: { ok: true, projects } };
      const jira = { connections: [connection], scope: { connectionId: '11', projectKey: 'APP', projectName: 'Aplicación' } };
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(String(input), 'http://x');
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (url.pathname === '/api/programs') return json({ programs: [] });
        if (init?.method === 'POST') calls.push({ path: url.pathname + url.search, body: init.body ? JSON.parse(String(init.body)) : {} });
        if (url.pathname.endsWith('/jira/project')) jira.scope = { connectionId: '11', projectKey: 'OPS', projectName: 'Operaciones' };
        if (url.pathname.startsWith('/api/settings/integrations')) return json({ ...INTEGRATIONS, jira });
        if (url.pathname === '/api/settings/workspaces') return json(WORKSPACES);
        return json(url.pathname === '/api/settings/accounts' ? ACCOUNTS : PAGE.admin);
      });
      show({ section: 'workspaces', workspace: 'contoso', integration: 'jira' });
      const field = (await screen.findByLabelText('Proyecto de JIRA')) as HTMLInputElement;

      fireEvent.change(field, { target: { value: 'nada' } });
      fireEvent.blur(field);

      expect(field.value).toBe('Aplicación (APP)');
      expect(calls).toEqual([]);

      fireEvent.change(field, { target: { value: 'ops' } });
      fireEvent.keyDown(field, { key: 'Enter' });

      await waitFor(() =>
        expect(calls).toEqual([{ path: '/api/settings/integrations/jira/project?workspace=contoso', body: { connection: '11', project: 'OPS' } }]),
      );
      await waitFor(() => expect(field.value).toBe('Operaciones (OPS)'));
    });

    it("on another workspace's GitHub page, chooses that one's issues", async () => {
      who = 'admin';
      show({ section: 'workspaces', workspace: 'contoso', integration: 'github' });

      fireEvent.click(await screen.findByText('Usar GitHub Issues'));

      await waitFor(() => expect(calls).toEqual([{ path: '/api/settings/integrations/issues/github?workspace=contoso', body: {} }]));
      expect(screen.getByText('Contoso').closest('.aj-crumbs')!.textContent).toBe('Workspaces › Contoso › GitHub');
    });

    it("shows Instalación with what isn't an integration", async () => {
      who = 'admin';
      show({ section: 'instalacion' });
      expect(await screen.findByRole('heading', { name: 'Instalación' })).toBeTruthy();
      expect(await screen.findByText('Clave de las integraciones')).toBeTruthy();
      expect(screen.getAllByText('○ Falta').length).toBe(1);
    });
  });
});
