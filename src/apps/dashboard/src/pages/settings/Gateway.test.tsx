// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsView } from '@apps/dashboard/src/shell/hooks.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Settings } from './Settings.js';

// A workspace's Claude through a gateway in Ajustes (#1302), with invented
// data: Northwind runs on its subscription «acme», and may have a gateway
// at gateway.example.com.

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
const CLAUDE = { id: '7', name: 'Claude · acme', integration: 'claude', account: 'acme', default: true, kind: 'subscription', baseUrl: null };
const GATEWAY = {
  id: '12',
  name: 'Claude · gateway del equipo',
  integration: 'claude',
  account: 'gateway-12',
  default: false,
  kind: 'gateway',
  baseUrl: 'https://gateway.example.com',
};
const MODELS = [
  { value: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5', provider: 'anthropic', efforts: ['low', 'high'] },
  { value: 'gpt-5', name: 'gpt-5', provider: 'openai', efforts: [] },
];

let agents: Array<Record<string, unknown>> = [CLAUDE];
let programs: unknown[] = [];
let state: Record<string, unknown> = {};
let refuse: string | null = null;
let list: { models: typeof MODELS; chosen: string[] | null; fresh: string[] } = { models: MODELS, chosen: null, fresh: [] };
let levels: Record<string, unknown> = {};
let exceptions: unknown[] = [];
const lists = () => {
  const at = new Date().toISOString();

  return { lists: ['claude', 'codex'].map((integration) => ({ integration, account: 'gateway-12', ...list, measuredAt: at, triedAt: at, error: null })) };
};
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  sessionStorage.clear();
  calls.length = 0;
  agents = [CLAUDE];
  programs = [];
  refuse = null;
  list = { models: MODELS, chosen: null, fresh: [] };
  levels = {};
  exceptions = [];
  state = { id: '12', baseUrl: 'https://gateway.example.com', models: 2, budget: { spent: 18.4, max: 50 }, state: 'ok', resetAt: null, error: null };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'POST') calls.push({ path, body });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/programs') return json({ programs });
      const workspaces = (extra = {}) => ({
        db: true,
        workspaces: [{ slug: 'default', name: 'Northwind', repos: ['acme/tienda'], agents, issues: null, code: null, ready: true, missing: [] }],
        ...extra,
      });
      if (path === '/api/settings/workspaces/default/gateways') {
        if (refuse) return json({ error: refuse }, 409);
        agents = [CLAUDE, body?.agent === 'codex' ? { ...GATEWAY, name: 'Codex · gateway del equipo', integration: 'codex' } : GATEWAY];
        return json(workspaces({ connected: '12' }));
      }
      if (path === '/api/settings/workspaces/default/claude/remove') {
        agents = agents.filter((a) => a.id !== CLAUDE.id);
        return json(workspaces());
      }
      if (path === '/api/settings/workspaces/default/gateways/12/models') {
        if (refuse) return json({ error: refuse }, 409);
        list = { ...list, chosen: body.models, fresh: [] };
        return json(lists());
      }
      if (path === '/api/settings/workspaces/default/gateways/12/check') return json({ ...state, state: 'ok' });
      if (path === '/api/settings/workspaces/default/gateways/12') return json(state);
      if (path === '/api/settings') return json(PAGE);
      if (path === '/api/settings/accounts') return json({ plans: [], cuentas: [] });
      if (path === '/api/settings/integrations') return json(INTEGRATIONS);
      if (path === '/api/settings/codex') return json({ accounts: [] });
      if (path === '/api/settings/models') return json(lists());
      if (path === '/api/settings/workspaces/default/models')
        return json({
          slug: 'default',
          name: 'Northwind',
          level: 'balanced',
          agents: agents.map((a) => ({ ...a, levels: a.id === '12' ? levels : {}, missing: [] })),
          exceptions,
          tasks: [],
        });
      return json(workspaces());
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = (view: Partial<SettingsView>) => {
  Object.assign(S.aj, { sec: 'workspaces', login: null, repo: null, cuenta: null, f: null, integration: view.integration ?? null, workspace: 'default' });
  return showPage(<Settings />, { snap: testSnapshot({ repos: ['acme/tienda'] }) }).shell;
};

const box = (model: string) => document.querySelector<HTMLInputElement>(`[data-gwmodel="${model}"]`)!;
const row = (id: string) => document.querySelector(`[data-gwpick="${id}"], [data-gwcheck="${id}"]`)!.closest('.aj-row')!;

describe('Ajustes → a workspace → Claude → a gateway (#1302)', () => {
  it('takes out an account without its token while Claude Code is not installed', async () => {
    // Arrange
    programs = [{ kind: 'claude', name: 'Claude Code', version: '2.1.304', page: '', bytes: 1, step: 'missing', used: false, waiting: 0 }];
    show({ integration: 'claude' });
    await screen.findByText('Sin token: se conecta después de instalar Claude Code.');

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));

    // Assert
    await screen.findByText('Sin conexión');
    expect(calls.map((c) => c.path)).toEqual(['/api/settings/workspaces/default/claude/remove']);
    expect(screen.queryByLabelText('Token de Claude')).toBeNull();
  });

  it('lists it next to the subscription, with what its key spent', async () => {
    // Arrange
    agents = [CLAUDE, GATEWAY];

    // Act
    show({ integration: 'claude' });

    // Assert
    await waitFor(() => expect(row('12').textContent).toContain('$18.40 de $50.00 de la clave'));
    expect(row('12').textContent).toContain('Claude · gateway del equipoGateway');
    expect(row('12').textContent).toContain('● Conectada · https://gateway.example.com · 2 modelos');
    expect(document.querySelector('[data-gwcheck]')).toBeNull();
  });

  it("says when it can't be used, and tries it again", async () => {
    // Arrange
    agents = [CLAUDE, GATEWAY];
    state = { ...state, budget: null, state: 'out', resetAt: new Date().toISOString() };
    show({ integration: 'claude' });
    const retry = await screen.findByText('Volver a probar');

    // Act
    fireEvent.click(retry);

    // Assert
    expect(row('12').textContent).toContain('● Sin cuota');
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/api/settings/workspaces/default/gateways/12/check']));
  });

  it('connects one, says why the gateway refused it, then asks for its levels', async () => {
    // Arrange
    refuse = 'El gateway respondió 401: la clave no es válida. Revísala y vuelve a intentarlo.';
    show({ integration: 'claude' });
    fireEvent.click(await screen.findByText('Agregar una conexión'));
    fireEvent.change(document.querySelector('[data-gwname]')!, { target: { value: 'Claude · gateway del equipo' } });
    fireEvent.change(document.querySelector('[data-gwurl]')!, { target: { value: 'https://gateway.example.com' } });
    fireEvent.change(document.querySelector('[data-gwkey]')!, { target: { value: 'sk-prueba' } });

    // Act
    fireEvent.click(document.querySelector('[data-gwsubmit]')!);
    const refused = await screen.findByRole('alert');
    refuse = null;
    fireEvent.click(document.querySelector('[data-gwsubmit]')!);

    // Assert
    expect(refused.textContent).toBe('El gateway respondió 401: la clave no es válida. Revísala y vuelve a intentarlo.');
    expect(calls[0]).toEqual({
      path: '/api/settings/workspaces/default/gateways',
      body: { name: 'Claude · gateway del equipo', url: 'https://gateway.example.com', key: 'sk-prueba' },
    });
    expect(await screen.findByText('Paso 2 de 3 · Modelos de Claude · gateway del equipo')).toBeTruthy();
    expect(screen.getByText('Elige al menos uno')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-gwall]')!);
    expect(await screen.findByText('Paso 3 de 3 · Niveles de Claude · gateway del equipo')).toBeTruthy();
    expect(calls.at(-1)).toEqual({ path: '/api/settings/workspaces/default/gateways/12/models', body: { models: ['claude-sonnet-4-5', 'gpt-5'] } });
    const fast = screen.getByLabelText('Modelo de Rápido con Claude · gateway del equipo') as HTMLSelectElement;
    expect([...fast.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Anthropic', 'OpenAI']);
  });

  it("connects Codex's from its own page, and asks for its levels with OpenAI's models first", async () => {
    // Arrange
    show({ integration: 'codex' });
    fireEvent.click(await screen.findByText('Agregar un gateway'));
    fireEvent.change(document.querySelector('[data-gwname]')!, { target: { value: 'Codex · gateway del equipo' } });
    fireEvent.change(document.querySelector('[data-gwurl]')!, { target: { value: 'https://gateway.example.com' } });
    fireEvent.change(document.querySelector('[data-gwkey]')!, { target: { value: 'sk-prueba' } });
    const hint = document.querySelector('[data-gwform]')!.textContent;

    // Act
    fireEvent.click(document.querySelector('[data-gwsubmit]')!);

    // Assert
    expect(hint).toContain('Uno compatible con la API de OpenAI (Responses).');
    await waitFor(() =>
      expect(calls[0]).toEqual({
        path: '/api/settings/workspaces/default/gateways',
        body: { name: 'Codex · gateway del equipo', url: 'https://gateway.example.com', key: 'sk-prueba', agent: 'codex' },
      }),
    );
    expect(await screen.findByText('Paso 2 de 3 · Modelos de Codex · gateway del equipo')).toBeTruthy();
    expect([...document.querySelectorAll('.gwm-h b')].map((g) => g.textContent)).toEqual(['OpenAI', 'Anthropic']);
    fireEvent.click(box('gpt-5'));
    fireEvent.click(document.querySelector('[data-gwnext]')!);
    expect(await screen.findByText('Se ofrece el modelo elegido')).toBeTruthy();
  });

  it('picks the models used: a level keeps its own and says where, and the rest of the page offers the picked ones (#1353)', async () => {
    // Arrange
    agents = [CLAUDE, GATEWAY];
    levels = { fast: { model: 'gpt-5' } };
    exceptions = [{ task: 'review-pr', integration: 'claude', level: 'fast', ronin: false }];
    show({ integration: 'claude' });
    fireEvent.click(await screen.findByRole('button', { name: 'Modelos' }));
    // With every model used, its groups start folded.
    fireEvent.click(screen.getByText('OpenAI', { selector: 'b' }));

    // Act
    const used = box('gpt-5');
    const said = used.closest('.gwm-m')!.textContent;
    fireEvent.click(document.querySelector('[data-gwgroup="anthropic"]')!);
    fireEvent.click(document.querySelector('[data-gwpicksave]')!);

    // Assert
    expect(used.disabled).toBe(true);
    expect(said).toContain('En uso: nivel Rápido, con la excepción de');
    await waitFor(() => expect(row('12').textContent).toContain('1 de 2 modelos'));
    expect(calls.at(-1)?.body).toEqual({ models: ['gpt-5'] });
    const balanced = screen.getByLabelText('Modelo de Equilibrado con Claude · gateway del equipo');
    expect([...balanced.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Elegir un modelo', 'gpt-5']);
  });

  it('says how many models are new, shows them unmarked, and why a pick was refused', async () => {
    // Arrange
    agents = [CLAUDE, GATEWAY];
    list = { models: MODELS, chosen: ['claude-sonnet-4-5'], fresh: ['gpt-5'] };
    refuse = 'Uno de esos modelos ya no está en el gateway.';
    show({ integration: 'claude' });

    // Act
    fireEvent.click(await screen.findByText('Verlo'));
    const seen = [...document.querySelectorAll<HTMLInputElement>('[data-gwmodel]')].map((b) => [b.dataset.gwmodel, b.checked]);
    fireEvent.click(box('gpt-5'));
    fireEvent.click(document.querySelector('[data-gwpicksave]')!);

    // Assert
    expect(row('12').textContent).toContain('1 modelo nuevo sin activar.');
    expect(seen).toEqual([['gpt-5', false]]);
    expect((await screen.findByRole('alert')).textContent).toBe('Uno de esos modelos ya no está en el gateway.');
    fireEvent.click(screen.getByText('Cancelar'));
  });

  it('finds a model by its name or its provider, and unmarks only what is in sight', async () => {
    // Arrange
    agents = [CLAUDE, GATEWAY];
    show({ integration: 'claude' });
    fireEvent.click(await screen.findByRole('button', { name: 'Modelos' }));

    // Act
    fireEvent.change(screen.getByLabelText('Buscar un modelo'), { target: { value: 'openai' } });
    const found = [...document.querySelectorAll<HTMLInputElement>('[data-gwmodel]')].map((b) => b.dataset.gwmodel);
    fireEvent.click(document.querySelector('[data-gwgroup="openai"]')!);

    // Assert
    expect(found).toEqual(['gpt-5']);
    expect(screen.getByText('1 de 2 elegidos')).toBeTruthy();
    fireEvent.click(screen.getByText('Cancelar'));
  });
});
