// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsView } from '@apps/dashboard/src/shell/hooks.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { CodexAccount } from './model.js';
import { Settings } from './Settings.js';

// A workspace's Codex in Ajustes (#1019), with invented data: Northwind runs
// on Claude, and the installation may have a Codex account «equipo».

const PAGE = {
  me: { login: 'ana-dev', admin: true },
  perfil: {},
  notificaciones: [],
  linear: [],
  valores: [],
  fixed: {},
  agente: { models: ['opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high'], model: 'opus', effort: 'high' },
  portal: { url: '' },
  dashboard: { url: '' },
};
const INTEGRATIONS = { db: true, ready: true, missing: [], key: true, personal: false, code: null, issues: null, options: { github: true } };
const CLAUDE = { id: '7', name: 'Claude · acme', integration: 'claude', account: 'acme', default: true };
const CODEX = { id: '9', name: 'Codex · equipo', integration: 'codex', account: 'equipo', default: false };
const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const account = (over: Partial<CodexAccount> = {}): CodexAccount => ({
  connection: '9',
  account: 'equipo',
  workspaces: ['default'],
  signedIn: true,
  email: 'persona@example.com',
  plan: 'ChatGPT Plus',
  quota: {
    state: 'available',
    measuredAt: new Date().toISOString(),
    windows: [
      { utilization: 0.42, minutes: 300, resetsAt: later(2) },
      { utilization: 0.17, minutes: 10_080, resetsAt: later(72) },
    ],
  },
  lostAt: null,
  login: null,
  ...over,
});

const program = (over: object) => ({
  kind: 'codex',
  name: 'Codex',
  version: '0.175.0',
  page: 'https://www.npmjs.com/package/@openai/codex/v/0.175.0',
  bytes: 153_619_436,
  got: 0,
  elapsedMs: 0,
  quietMs: 0,
  auto: false,
  why: null,
  retryAt: null,
  used: false,
  waiting: 0,
  ...over,
});

let agents: Array<typeof CLAUDE> = [CLAUDE];
let accounts: CodexAccount[] = [];
let login: Record<string, unknown> = {};
let models: unknown = { lists: [] };
let levels: Record<string, unknown> = {};
let programs: unknown[] = [];
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  agents = [CLAUDE];
  accounts = [];
  models = { lists: [] };
  levels = {};
  programs = [];
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'POST') calls.push({ path, body });
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/programs') return json({ programs });
      const workspaces = {
        db: true,
        workspaces: [{ slug: 'default', name: 'Northwind', repos: ['acme/tienda'], agents, issues: null, code: null, ready: true, missing: [] }],
      };
      if (path === '/api/settings') return json(PAGE);
      if (path === '/api/settings/accounts') return json({ plans: [], cuentas: [] });
      if (path === '/api/settings/integrations') return json(INTEGRATIONS);
      if (path === '/api/settings/codex') return json({ accounts });
      if (path === '/api/settings/workspaces/default/codex/login') return json(login);
      if (/^\/api\/settings\/codex\/[^/]+\/login(\/cancel)?$/.test(path)) return json(login);
      if (path === '/api/settings/codex/equipo/quota') return json({ accounts });
      if (path === '/api/settings/models') return json(models);
      if (path === '/api/settings/workspaces/default/models')
        return json({
          slug: 'default',
          name: 'Northwind',
          level: 'balanced',
          agents: agents.map((a) => ({ ...a, levels: a.integration === 'codex' ? levels : {}, missing: [] })),
          exceptions: [],
          tasks: [],
        });
      return json(workspaces);
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = (view: Partial<SettingsView>) => {
  Object.assign(S.aj, { sec: 'workspaces', login: null, repo: null, cuenta: null, f: null, integration: view.integration ?? null, workspace: 'default' });
  return showPage(<Settings />, { snap: testSnapshot({ repos: ['acme/tienda'] }) }).shell;
};

describe('Ajustes → a workspace → Codex (#1019)', () => {
  it("opens Codex's page from its card, which says whether it's connected and has its session", async () => {
    // Arrange
    const shell = show({});
    const card = await screen.findByText('Codex');

    // Act
    fireEvent.click(card.closest('a')!);

    // Assert
    expect(card.closest('a')!.textContent).toContain('Disponible');
    expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/codex');
    cleanup();
    agents = [CLAUDE, CODEX];
    accounts = [account({ lostAt: '2026-12-14T10:00:00Z' })];
    show({});
    await waitFor(() => expect(document.querySelector('[data-intcard="agent:codex"]')!.textContent).toContain('○ Sin sesión'));
  });

  it('says it is connected through its gateway, also when its account lost its session', async () => {
    // Arrange
    const gateway = { id: '12', name: 'Codex · gateway', integration: 'codex', account: 'gateway-12', default: true, kind: 'gateway' };
    agents = [CODEX, gateway];
    accounts = [account({ lostAt: '2026-12-14T10:00:00Z' })];

    // Act
    show({});

    // Assert
    await waitFor(() => expect(document.querySelector('[data-intcard="agent:codex"]')!.textContent).toContain('● En uso'));
  });

  it('is installed before an account or a gateway is connected (#1381)', async () => {
    programs = [program({ step: 'missing' })];

    show({ integration: 'codex' });

    await screen.findByText('Hace falta instalar Codex');
    expect(screen.getByText('Se conecta después de instalar Codex.')).toBeTruthy();
    expect([screen.queryByText('Iniciar sesión'), screen.queryByText('Agregar un gateway')]).toEqual([null, null]);
    fireEvent.click(screen.getByRole('button', { name: 'Instalar' }));
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/api/programs/codex/install']));
  });

  it('keeps its account in sight while an update installs (#1381)', async () => {
    programs = [program({ step: 'installing', got: 15_000_000, used: true, auto: true })];
    agents = [CLAUDE, CODEX];
    accounts = [account()];

    show({ integration: 'codex' });

    await screen.findByText('Instalando Codex');
    expect(screen.getAllByText('Codex · equipo').length).toBeGreaterThan(0);
  });

  it('signs an account in with the code codex gives, named after the workspace, until it ends', async () => {
    // Arrange
    vi.useFakeTimers({ shouldAdvanceTime: true });
    login = { account: 'default', step: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'K7QF-2M9XA', expiresAt: later(0.25), startedAt: '' };
    const shell = show({ integration: 'codex' });
    const name = (await screen.findByLabelText('Nombre de la cuenta de Codex')) as HTMLInputElement;

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    const code = await screen.findByText('K7QF-2M9XA');
    const link = screen.getByRole('link', { name: 'auth.openai.com/codex/device' }).getAttribute('href');
    const expiry = screen.getByText(/vence en/).textContent;
    login = { ...login, step: 'done' };
    await vi.advanceTimersByTimeAsync(2_000);

    // Assert
    expect(name.value).toBe('default');
    expect(code).toBeTruthy();
    expect(link).toBe('https://auth.openai.com/codex/device');
    expect(expiry).toMatch(/Esperando… vence en 1[45]:\d\d/);
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Guardado: la cuenta default de Codex queda conectada a Northwind.'));
    expect(calls[0]).toEqual({ path: '/api/settings/workspaces/default/codex/login', body: { account: 'default' } });
  });

  it('cancels a login under way', async () => {
    // Arrange
    login = { account: 'default', step: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'K7QF-2M9XA', expiresAt: later(0.25), startedAt: '' };
    show({ integration: 'codex' });
    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar sesión' }));
    await screen.findByText('K7QF-2M9XA');
    login = { ...login, step: 'cancelled' };

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    // Assert
    await waitFor(() => expect(screen.queryByText('K7QF-2M9XA')).toBeNull());
    expect(calls.map((c) => c.path)).toEqual(['/api/settings/workspaces/default/codex/login', '/api/settings/codex/default/login/cancel']);
  });

  it('offers an account the installation already has instead of signing in again', async () => {
    // Arrange
    accounts = [account({ workspaces: ['contoso'] })];
    show({ integration: 'codex' });
    const other = (await screen.findByLabelText('Cuenta de Codex ya conectada')) as HTMLSelectElement;

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));

    // Assert
    expect(other.value).toBe('equipo');
    await waitFor(() => expect(calls).toEqual([{ path: '/api/settings/workspaces/default/codex', body: { account: 'equipo' } }]));
  });

  it('shows the connected account, its plan and one row per window, and measures it again with Actualizar', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    const shell = show({ integration: 'codex' });
    await screen.findByText('Ventana de 5 h');

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));

    // Assert
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Medido: 42% de la ventana de 5 h.'));
    expect(screen.getByText(/● Conectada/).parentElement!.textContent).toContain('● Conectada · ChatGPT Plus · persona@example.com');
    expect(screen.getByText('Semana')).toBeTruthy();
    expect(screen.getByText('42%')).toBeTruthy();
    expect(screen.getByText('ChatGPT Plus', { selector: '.aj-ro' })).toBeTruthy();
    expect(calls.map((c) => c.path)).toEqual(['/api/settings/codex/equipo/quota']);
  });

  it('says there is no measurement before the first, and Volver a probar while out of quota', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account({ quota: null })];
    show({ integration: 'codex' });

    // Act
    const none = await screen.findByText(/Todavía no hay medición/);
    cleanup();
    accounts = [account({ quota: { state: 'exhausted', resetAt: later(5), windows: [{ utilization: 1, minutes: 10_080, resetsAt: later(5) }] } })];
    show({ integration: 'codex' });

    // Assert
    expect(none).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Volver a probar' })).toBeTruthy();
    expect(screen.getByText('● Sin cuota')).toBeTruthy();
  });

  it('says since when it lost its session, with Iniciar sesión and Quitar', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account({ lostAt: new Date(Date.now() - 2 * 3_600_000).toISOString() })];
    show({ integration: 'codex' });

    // Act
    const lost = await screen.findByText('● Sin sesión');
    fireEvent.click(document.querySelector('[data-intcodexremove]')!);

    // Assert
    expect(lost.parentElement!.textContent).toContain('desde hace 2h');
    expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeTruthy();
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/api/settings/workspaces/default/codex/remove']));
  });

  it('chooses the default agent on the Claude page and on the Codex one, among its connections (#1302)', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    show({ integration: 'claude' });
    const select = (await screen.findByLabelText('Agente por defecto de Northwind')) as HTMLSelectElement;
    const options = [...select.options].map((o) => o.textContent);

    // Act
    fireEvent.change(select, { target: { value: '9' } });
    await waitFor(() => expect(calls).toHaveLength(1));
    cleanup();
    show({ integration: 'codex' });
    const there = (await screen.findByLabelText('Agente por defecto de Northwind')) as HTMLSelectElement;

    // Assert
    expect(calls[0]).toEqual({ path: '/api/settings/workspaces/default/agents', body: { connection: '9', default: true } });
    expect([...there.options].map((o) => o.textContent)).toEqual(options);
  });

  // The levels of the account (#1137): which of its models each one is.
  it("chooses each level's model from the account's list, and its effort from the model's", async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    levels = { fast: { model: 'gpt-9-luna', effort: 'low' }, balanced: { model: 'gpt-9-luna' } };
    const luna = { value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' };
    const sol = { value: 'gpt-8-sol', name: 'GPT-8-Sol', efforts: ['low'] };
    const at = new Date().toISOString();
    models = { lists: [{ integration: 'codex', account: 'equipo', models: [luna, sol], measuredAt: at, triedAt: at, error: null }] };
    show({ integration: 'codex' });
    const fast = (await screen.findByLabelText('Modelo de Rápido con Codex')) as HTMLSelectElement;
    await waitFor(() => expect(fast.options.length).toBe(3));

    // Act
    fireEvent.change(fast, { target: { value: 'gpt-8-sol' } });

    // Assert
    expect([...(screen.getByLabelText('Modelo de Avanzado con Codex') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'Elegir un modelo',
      'GPT-9-Luna',
      'GPT-8-Sol',
    ]);
    expect([...(screen.getByLabelText('Esfuerzo de Equilibrado con Codex') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'El del modelo',
      'low',
      'medium',
      'high',
    ]);
    expect(screen.getByText(/Falta elegir el modelo de Avanzado/)).toBeTruthy();
    // They're read with Actualizar, in Uso ahora: the row has no button of its own.
    expect(document.querySelector('[data-ajmodelsread]')).toBeNull();
    await waitFor(() =>
      expect(calls).toEqual([{ path: '/api/settings/models/codex/equipo/levels', body: { level: 'fast', model: 'gpt-8-sol', effort: null } }]),
    );
  });
});
