// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { Settings } from './Settings.js';

// The machines of a workspace in Ajustes (#1340), with invented data.

const PAGE = {
  me: { login: 'ana-dev', admin: true },
  perfil: {},
  notificaciones: [],
  linear: [],
  valores: [],
  fixed: {},
  portal: { url: '' },
  dashboard: { url: '' },
};
const URL_ = 'https://ronin.example.com:8443';
const GB = 1024 ** 3;
const RUNNER = {
  id: '3',
  name: 'taller',
  slots: 2,
  state: 'connected',
  codeUntil: null,
  lastSeenAt: new Date().toISOString(),
  machine: { cores: 8, cpu: 0.58, memUsedBytes: 9 * GB, memTotalBytes: 32 * GB, diskFreeBytes: 120 * GB },
  paused: [] as string[],
  running: [] as string[],
};
const WAITING = { ...RUNNER, state: 'waiting', codeUntil: '2099-01-01T00:00:00Z', lastSeenAt: null, machine: null };

let runners: object[] = [];
let url: string | null = URL_;
let takesRuns = false;
let central = 'busy';
const calls: Array<{ path: string; body: unknown }> = [];

beforeEach(() => {
  calls.length = 0;
  runners = [];
  url = URL_;
  takesRuns = false;
  central = 'busy';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'POST') {
        calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
        if (path.endsWith('/runners')) {
          runners = [WAITING];
          return json({ url, takesRuns, central, runners, added: { id: '3', code: 'RNR-ABCDE-FGHJK' } });
        }
      }
      if (path.includes('/runners')) return json({ url, takesRuns, central, runners });
      if (path === '/api/settings') return json(PAGE);
      return json({
        db: true,
        workspaces: [{ slug: 'default', name: 'Northwind', repos: [], agents: [], issues: null, code: null, ready: null, missing: [] }],
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const show = () => {
  Object.assign(S.aj, { sec: 'workspaces', login: null, repo: null, cuenta: null, f: null, integration: 'runners', workspace: 'default' });
  showPage(<Settings />, { snap: testSnapshot({ repos: ['acme/tienda'] }) });
};

describe('the runners of a workspace', () => {
  it('adds one and shows its command until the machine joins', async () => {
    show();
    fireEvent.click(await screen.findByText('Agregar un runner'));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'taller' } });

    fireEvent.click(screen.getByText('Continuar'));

    expect(await screen.findByText(`scripts/runner.sh join ${URL_} RNR-ABCDE-FGHJK`)).toBeTruthy();
    expect(calls[0]).toEqual({ path: '/api/settings/workspaces/default/runners', body: { name: 'taller', slots: 2 } });
    expect(screen.getByRole('status').textContent).toContain('Esperando a la máquina');
  });

  it('says how a machine is, and pauses it', async () => {
    runners = [RUNNER];
    show();

    fireEvent.click(await screen.findByLabelText('Detalles de taller'));
    fireEvent.click(screen.getByText('Pausar'));

    expect(document.body.textContent).toContain('Conectado · CPU 58% · memoria 9 de 32 GB');
    await waitFor(() => expect(calls[0]).toEqual({ path: '/api/settings/workspaces/default/runners/3/pause', body: { paused: true } }));
  });

  it('says what one is running, and what goes with it', async () => {
    takesRuns = true;
    runners = [{ ...RUNNER, running: ['review-pr #7'] }];
    show();

    fireEvent.click(await screen.findByLabelText('Detalles de taller'));

    expect(document.body.textContent).toContain('Conectado · 1 de 2 turnos en uso');
    expect(screen.getByText('review-pr #7')).toBeTruthy();
    expect(document.body.textContent).toContain('viajan sus credenciales');
  });

  it('asks again before taking one out', async () => {
    runners = [RUNNER];
    show();
    fireEvent.click(await screen.findByLabelText('Detalles de taller'));

    fireEvent.click(screen.getByText('Quitar'));
    const before = calls.length;
    fireEvent.click(screen.getByText('Quitar taller'));

    expect(before).toBe(0);
    await waitFor(() => expect(calls[0].path).toBe('/api/settings/workspaces/default/runners/3/remove'));
  });

  it('runs it all in the central node while there is no other machine', async () => {
    takesRuns = true;
    runners = [WAITING];

    show();
    const select = (await screen.findByLabelText('Uso del nodo central')) as HTMLSelectElement;

    expect([select.disabled, select.value]).toEqual([true, 'any']);
    expect(screen.getByText('Sin otros runners, corre todo aquí.')).toBeTruthy();
  });

  it('changes how much the central node is used', async () => {
    takesRuns = true;
    runners = [RUNNER];

    show();
    const select = (await screen.findByLabelText('Uso del nodo central')) as HTMLSelectElement;
    const shown = [select.disabled, select.value];
    fireEvent.change(select, { target: { value: 'never' } });

    expect(shown).toEqual([false, 'busy']);
    await waitFor(() => expect(calls[0]).toEqual({ path: '/api/settings/workspaces/default/runners/central', body: { use: 'never' } }));
  });

  it('has none with one person, whose ronin no other machine reaches', async () => {
    url = null;

    show();

    expect(await screen.findByText('En el modo personal, ronin corre todo en esta máquina.')).toBeTruthy();
  });
});
