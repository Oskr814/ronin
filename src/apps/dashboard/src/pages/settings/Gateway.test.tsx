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
let state: Record<string, unknown> = {};
let refuse: string | null = null;
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  agents = [CLAUDE];
  refuse = null;
  state = { id: '12', baseUrl: 'https://gateway.example.com', models: 2, budget: { spent: 18.4, max: 50 }, state: 'ok', resetAt: null, error: null };
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (init?.method === 'POST') calls.push({ path, body });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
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
      if (path === '/api/settings/workspaces/default/gateways/12/check') return json({ ...state, state: 'ok' });
      if (path === '/api/settings/workspaces/default/gateways/12') return json(state);
      if (path === '/api/settings') return json(PAGE);
      if (path === '/api/settings/accounts') return json({ plans: [], cuentas: [] });
      if (path === '/api/settings/integrations') return json(INTEGRATIONS);
      if (path === '/api/settings/codex') return json({ accounts: [] });
      if (path === '/api/settings/models') {
        const at = new Date().toISOString();
        return json({
          lists: ['claude', 'codex'].map((integration) => ({ integration, account: 'gateway-12', models: MODELS, measuredAt: at, triedAt: at, error: null })),
        });
      }
      if (path === '/api/settings/workspaces/default/models')
        return json({
          slug: 'default',
          name: 'Northwind',
          level: 'balanced',
          agents: agents.map((a) => ({ ...a, levels: {}, missing: [] })),
          exceptions: [],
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

const row = (id: string) => document.querySelector(`[data-gwedit="${id}"]`)!.closest('.aj-row')!;

describe('Ajustes → a workspace → Claude → a gateway (#1302)', () => {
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
    expect(await screen.findByText('Paso 2 de 2 · Niveles de Claude · gateway del equipo')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.conn-models')!.textContent).toBe('claude-sonnet-4-5gpt-5'));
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
    expect(await screen.findByText('Paso 2 de 2 · Niveles de Codex · gateway del equipo')).toBeTruthy();
    await waitFor(() => expect([...document.querySelectorAll('.conn-models .other')].map((m) => m.textContent)).toEqual(['claude-sonnet-4-5']));
  });
});
