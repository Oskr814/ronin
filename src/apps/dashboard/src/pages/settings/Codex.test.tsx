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
  tareas: [],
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

let agents: Array<typeof CLAUDE> = [CLAUDE];
let accounts: CodexAccount[] = [];
let login: Record<string, unknown> = {};
let models: unknown = { lists: [] };
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  agents = [CLAUDE];
  accounts = [];
  models = { lists: [] };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'POST') calls.push({ path, body });
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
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

  it('chooses the default agent on the Claude page and on the Codex one, with the same words', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    show({ integration: 'claude' });
    const seg = await screen.findByRole('group', { name: 'Agente por defecto de Northwind' });
    const words = seg.closest('.aj-row')!.textContent;

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    cleanup();
    show({ integration: 'codex' });
    const there = await screen.findByRole('group', { name: 'Agente por defecto de Northwind' });

    // Assert
    expect(words).toContain('Claude corre las tareas de Northwind cuando nadie elige otro agente. Codex sigue conectado, sin esas tareas.');
    expect(calls[0]).toEqual({ path: '/api/settings/workspaces/default/agents', body: { connection: '9', default: true } });
    expect(there.closest('.aj-row')!.textContent).toBe(words);
  });

  // An empty fast or normal level runs on the account's small model (#1048).
  const lunaList = (small: string | null) => {
    const at = new Date().toISOString();
    const luna = { value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: ['low', 'high'] };
    const mini = { value: 'gpt-9-luna-mini', name: 'GPT-9-Luna mini', efforts: ['low'] };

    return { lists: [{ integration: 'codex', account: 'equipo', models: [luna, mini], measuredAt: at, triedAt: at, error: null, small }] };
  };
  const emptyOption = (tier: string) => (screen.getByLabelText(`Modelo del nivel ${tier} en Northwind`) as HTMLSelectElement).options[0].textContent;

  it('says an empty fast or normal level runs on the small model of the account', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    models = lunaList('gpt-9-luna-mini');

    // Act
    show({ integration: 'codex' });
    await screen.findByRole('option', { name: 'Por defecto (GPT-9-Luna)' });

    // Assert
    expect([emptyOption('rápido'), emptyOption('normal')]).toEqual(['Por defecto (GPT-9-Luna mini)', 'Por defecto (GPT-9-Luna mini)']);
  });

  it('says each task chooses when the account has no small model', async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    models = lunaList(null);

    // Act
    show({ integration: 'codex' });
    await screen.findByRole('option', { name: 'Por defecto (GPT-9-Luna)' });

    // Assert
    expect(emptyOption('rápido')).toBe('El de cada tarea');
  });

  // The models of each level, of the ones the account has (#1019).
  it("chooses each level's model from the account's list, and its effort from the model's", async () => {
    // Arrange
    agents = [CLAUDE, CODEX];
    accounts = [account()];
    const luna = { value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' };
    const sol = { value: 'gpt-8-sol', name: 'GPT-8-Sol', efforts: ['low'] };
    const at = new Date().toISOString();
    models = { lists: [{ integration: 'codex', account: 'equipo', models: [luna, sol], measuredAt: at, triedAt: at, error: null }] };
    show({ integration: 'codex' });
    const deep = (await screen.findByRole('option', { name: 'Por defecto (GPT-9-Luna)' })).closest('select')!;
    const fast = screen.getByLabelText('Modelo del nivel rápido en Northwind') as HTMLSelectElement;

    // Act
    fireEvent.change(fast, { target: { value: 'gpt-8-sol' } });

    // Assert
    expect([...deep.options].map((o) => o.textContent)).toEqual(['Por defecto (GPT-9-Luna)', 'GPT-9-Luna', 'GPT-8-Sol']);
    expect([...(screen.getByLabelText('Esfuerzo del nivel profundo en Northwind') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'Por defecto (high)',
      'low',
      'medium',
      'high',
    ]);
    expect(screen.getByText(/Los que tiene la cuenta, según Codex/)).toBeTruthy();
    // They're read with Actualizar, in Uso ahora: the row has no button of its own.
    expect(document.querySelector('[data-ajmodelsread]')).toBeNull();
    await waitFor(() =>
      expect(calls).toEqual([{ path: '/api/settings/workspaces/default/agent', body: { agent: 'codex', tiers: { fast: { model: 'gpt-8-sol' } } } }]),
    );
  });
});
