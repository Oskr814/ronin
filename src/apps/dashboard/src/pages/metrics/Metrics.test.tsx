// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { RequestMetrics } from './Requests.js';
import { Autonomy } from './Autonomy.js';
import { Subscription } from './Subscription.js';
import { Work } from './Work.js';

// Invented data, computed by the server's own functions (domains/metrics).
const DATA = JSON.parse(readFileSync(join(import.meta.dirname, 'fixture.test.json'), 'utf8'));

// Métricas → Pedidos (#428): the same, from two invented requests (one
// waiting for a dev two days, as prioritario; one big, its issue assigned
// to beto-dev) through computeRequestMetrics.
const REQUESTS = JSON.parse(readFileSync(join(import.meta.dirname, 'requests.fixture.test.json'), 'utf8'));

// What came of ronin's merged changes (#739), as the API gives it.
const AUTONOMY = {
  repos: ['acme/tienda'],
  repo: null,
  days: 30,
  database: true,
  apps: [
    {
      app: 'backoffice',
      total: 3,
      byScope: { A1: 2, A2: 1, A3: 0, A4: 0 },
      matrix: {
        A1: { A1: 1, A2: 1, A3: 0, A4: 0 },
        A2: { A1: 0, A2: 0, A3: 0, A4: 0 },
        A3: { A1: 0, A2: 0, A3: 0, A4: 0 },
        A4: { A1: 0, A2: 0, A3: 0, A4: 0 },
      },
      estimated: 2,
      under: 1,
      over: 0,
      deviations: 1,
    },
  ],
  levels: [],
  proposals: [
    {
      id: '3',
      repo: 'acme/tienda',
      workspace: 'tienda',
      kind: 'guideline',
      target: 'DESIGN.md',
      change: '- Sin colores fuera de la paleta.',
      why: 'Tres rechazos por color.',
      cases: ['P-1', 'P-4'],
      status: 'open',
      createdAt: new Date().toISOString(),
    },
  ],
  byRepo: [
    {
      repo: 'acme/tienda',
      readiness: [
        { app: 'backoffice', scope: 'A1', level: 'shadow', cases: 15, clean: 15, shadowCases: 15, shadowAgreed: 15, ready: true },
        { app: 'backoffice', scope: 'A3', level: 'review', cases: 2, clean: 2, shadowCases: 0, shadowAgreed: 0, ready: false },
        { app: 'backoffice', scope: 'A4', level: 'review', cases: 0, clean: 0, shadowCases: 0, shadowAgreed: 0, ready: false },
      ],
    },
  ],
  recent: [
    {
      repo: 'acme/tienda',
      pr: 40,
      app: 'backoffice',
      source: 'portal',
      requestNumber: 7,
      estimated: 'A1',
      actual: 'A2',
      reasons: ['zona compartida: packages/ui/**'],
      deviation: { files: ['packages/ui/Table.tsx'], zones: ['packages/ui/**'] },
      files: 3,
      mergedAt: new Date().toISOString(),
    },
  ],
};

const asked: string[] = [];
const levelsSet: unknown[] = [];
beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      asked.push(url.pathname + url.search);
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url.pathname === '/api/metrics/subscription') return json(DATA.subscription);
      if (url.pathname === '/api/metrics/autonomy/level') {
        levelsSet.push(JSON.parse(String(init?.body)));
        return json({ levels: [] });
      }
      if (url.pathname === '/api/metrics/autonomy/proposals/3') {
        levelsSet.push({ proposal: JSON.parse(String(init?.body)) });
        return json({ proposal: { ...AUTONOMY.proposals[0], status: 'applied', result: 'https://github.com/acme/tienda/issues/9' } });
      }
      if (url.pathname === '/api/metrics/autonomy') return json(AUTONOMY);
      if (url.pathname === '/api/metrics/requests') return json(REQUESTS[url.searchParams.get('days') === '7' ? '7' : '30']);
      if (url.pathname === '/api/metrics') return json(DATA[url.searchParams.get('days') ?? '30']);
      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const shell = testShell();
const show = (page: ReactNode) => showPage(page, { shell, snap: testSnapshot({ repos: ['acme/tienda', 'acme/web'] }) });

describe('Métricas → Trabajo, in React', () => {
  it('draws the period it read, and reads another when asked', async () => {
    const { container } = show(<Work />);
    await waitFor(() => expect(container.querySelector('.mt-tiles')).not.toBeNull());
    expect(screen.getByText(/Últimos 30 días/)).toBeTruthy();
    expect(container.querySelectorAll('.mt-tiles .tile')).toHaveLength(6);
    fireEvent.click(screen.getByText('7 días'));
    await waitFor(() => expect(screen.getByText(/Últimos 7 días/)).toBeTruthy());
    expect(asked).toEqual(['/api/metrics?days=30', '/api/metrics?days=7']);
  });

  it('sorts the people and opens one, whose items open in the dashboard', async () => {
    const { container } = show(<Work />);
    await waitFor(() => expect(container.querySelector('.mt-ppl')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Persona' }));
    const logins = () => [...container.querySelectorAll('tr.mt-p .mt-who')].map((e) => e.textContent?.replace('agente', '').trim());
    expect(logins()).toEqual([...logins()].sort());
    fireEvent.click(container.querySelector('tr.mt-p td:nth-child(2)')!);
    await waitFor(() => expect(container.querySelector('tr.mt-det')).not.toBeNull());
    const item = container.querySelector<HTMLButtonElement>('tr.mt-det button.link');
    if (item) {
      fireEvent.click(item);
      expect(shell.openItem).toHaveBeenCalledWith(expect.stringMatching(/^acme\/\w+#\d+$/));
    }
  });
});

describe('Métricas → Suscripción, in React', () => {
  it('draws each account, and one when chosen; the plan opens Ajustes', async () => {
    const { container } = show(<Subscription />);
    await waitFor(() => expect(container.querySelectorAll('.su-acc')).toHaveLength(2));
    fireEvent.change(container.querySelector('#su-cuenta')!, { target: { value: 'personal' } });
    expect(container.querySelectorAll('.su-acc')).toHaveLength(1);
    // The tasks in words: fix-issue is "Resolver issue".
    expect(screen.getAllByText('Resolver issue').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('Cambiar el plan'));
    expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'default/claude');
    fireEvent.click(screen.getByRole('tab', { name: 'Trabajo' }));
    expect(shell.openMetrics).toHaveBeenCalledWith('trabajo');
  });
});

describe('Métricas → Pedidos, in React (#428)', () => {
  it('draws the period, the team, the accounts and where they wait; a request opens in Pedidos', async () => {
    const { container } = show(<RequestMetrics />);
    await waitFor(() => expect(container.querySelector('.mt-tiles')).not.toBeNull());
    expect(container.querySelectorAll('.mt-tiles .tile')).toHaveLength(6);
    expect(screen.getByText('1 a un dev · 1 grandes')).toBeTruthy();
    expect(container.querySelector('.mt-plain .mt-who')?.textContent).toBe('beto-dev');
    expect(screen.getByText('Ana Pérez')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'P-2' }));
    expect(shell.openRequest).toHaveBeenCalledWith(2);
    // The period is Trabajo's, kept from what was chosen there.
    fireEvent.click(screen.getByText('30 días'));
    await waitFor(() => expect(screen.getByText(/Últimos 30 días/)).toBeTruthy());
    expect(asked.at(-1)).toBe('/api/metrics/requests?days=30');
    fireEvent.click(screen.getByRole('tab', { name: 'Trabajo' }));
    expect(shell.openMetrics).toHaveBeenCalledWith('trabajo');
  });
});

describe('Métricas → Autonomía, in React (#739)', () => {
  it('draws each app by scope, the estimate against the diff and the last ones', async () => {
    const { container } = show(<Autonomy />);

    await waitFor(() => expect(screen.getByText('Estimado contra real')).toBeTruthy());

    const firstRow = [...container.querySelectorAll('.mt-plain tbody tr')][0];
    expect([...firstRow.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['backoffice', '2', '1', '—', '—', '2', '1 de 2', '1 de 2']);
    expect(screen.getByText('tienda#40 · P-7')).toBeTruthy();
    expect(screen.getByText('zona compartida: packages/ui/** · fuera de la propuesta: packages/ui/**, packages/ui/Table.tsx')).toBeTruthy();
    expect(asked).toContain('/api/metrics/autonomy?days=30');
    // Each scope's level, up to its ceiling, and whether it's ready to go up.
    const a1 = screen.getByRole('combobox', { name: 'Nivel de backoffice, Menor' }) as HTMLSelectElement;
    const a3 = screen.getByRole('combobox', { name: 'Nivel de backoffice, Estructural' }) as HTMLSelectElement;
    expect([...a3.options].map((o) => o.value)).toEqual(['review', 'shadow', 'tacit']);
    expect(screen.getByText('Listo para subir')).toBeTruthy();
    expect(screen.getByText('Faltan 13 casos')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Nivel de backoffice, Del equipo' })).toBeNull();
    fireEvent.change(a1, { target: { value: 'tacit' } });
    await waitFor(() => expect(levelsSet).toEqual([{ repo: 'acme/tienda', app: 'backoffice', scope: 'A1', level: 'tacit' }]));
    // What the periodic review proposed: a guideline becomes an issue.
    expect(screen.getByText('Tres rechazos por color.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir un issue' }));
    await waitFor(() => expect(levelsSet.at(-1)).toEqual({ proposal: { action: 'apply' } }));
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Listo: el issue quedó abierto en el repositorio del producto.'));
    fireEvent.click(screen.getByRole('tab', { name: 'Pedidos' }));
    expect(shell.openMetrics).toHaveBeenCalledWith('pedidos');
  });
});
