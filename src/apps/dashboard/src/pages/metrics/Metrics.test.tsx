// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { keepView } from '@apps/dashboard/src/lib/view-state.js';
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
      workspace: 'tienda',
      readiness: [
        {
          app: 'backoffice',
          scope: 'A1',
          level: 'shadow',
          cases: 14,
          clean: 12,
          shadowCases: 5,
          shadowAgreed: 4,
          shadowPending: 6,
          misses: [
            { pr: 40, request: 7, why: 'tocó lo que la propuesta no nombraba: Table.tsx' },
            { request: 8, why: 'el dev decidió distinto de lo que el agente habría hecho' },
          ],
          ready: false,
        },
        { app: 'backoffice', scope: 'A3', level: 'review', cases: 15, clean: 15, shadowCases: 0, shadowAgreed: 0, shadowPending: 0, misses: [], ready: true },
        { app: 'backoffice', scope: 'A4', level: 'review', cases: 0, clean: 0, shadowCases: 0, shadowAgreed: 0, shadowPending: 0, misses: [], ready: false },
      ],
    },
  ],
  titles: { '1': 'Botón azul en la tienda', '4': 'Otro botón azul', '7': 'El total en negrita', '8': 'Una columna más' },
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
      if (url.pathname === '/api/metrics/subscription') {
        // equipo, used by another workspace too: one the session sees, and one it doesn't.
        const [equipo, ...rest] = DATA.subscription.cuentas;
        return json({ ...DATA.subscription, cuentas: [{ ...equipo, sharedWith: { names: ['Oficina'], others: 1 } }, ...rest] });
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
// The dashboard is in tienda (#708); oficina is the person's other workspace.
const WORKSPACES = {
  current: 'tienda',
  list: [
    { slug: 'tienda', name: 'Tienda', repos: ['acme/tienda', 'acme/web'] },
    { slug: 'oficina', name: 'Oficina', repos: ['acme/oficina'] },
  ],
};
const show = (page: ReactNode, workspaces: unknown = WORKSPACES) =>
  showPage(page, { shell, snap: testSnapshot({ repos: ['acme/tienda', 'acme/web'], workspaces } as never) });

describe('Métricas → Trabajo, in React', () => {
  it('draws the period it read, and reads another when asked', async () => {
    const { container } = show(<Work />);
    await waitFor(() => expect(container.querySelector('.mt-tiles')).not.toBeNull());
    expect(screen.getByText(/Últimos 30 días/)).toBeTruthy();
    expect(container.querySelectorAll('.mt-tiles .tile')).toHaveLength(6);
    fireEvent.click(screen.getByText('7 días'));
    await waitFor(() => expect(screen.getByText(/Últimos 7 días/)).toBeTruthy());
    expect(asked).toEqual(['/api/metrics?workspace=tienda&days=30', '/api/metrics?workspace=tienda&days=7']);
  });

  it('reads the workspace the dashboard is in, without a selector of its own', async () => {
    // Act
    const { container } = show(<Work />);

    // Assert
    await waitFor(() => expect(container.querySelector('.mt-tiles')).not.toBeNull());
    expect(screen.getByText(/Cómo se mueve el trabajo en Tienda/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Workspace' })).toBeNull();
    expect(asked.every((path) => path.includes('workspace=tienda'))).toBe(true);
  });

  it('reads nothing without a workspace', async () => {
    // Act
    show(<Work />, { current: null, list: [] });

    // Assert
    expect(screen.getByText('Sin un workspace no hay nada que medir.')).toBeTruthy();
    expect(asked).toEqual([]);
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

  it('lists the problems the review missed, each opening its change (#1341)', async () => {
    // Arrange
    show(<Work />);
    const card = (await screen.findByRole('heading', { name: 'Lo que la review no vio' })).closest('section')!;

    // Act
    fireEvent.click(within(card).getByRole('link', { name: '#12' }));

    // Assert
    expect(card.querySelector('.mt-big')?.textContent).toBe('3 problemas encontró una persona');
    expect([...card.querySelectorAll('.mt-legend span')].map((e) => e.textContent)).toEqual(['Se veía en el código · 2', 'Solo en la pantalla · 1']);
    expect(within(card).getByText('de 12')).toBeTruthy();
    expect(card.querySelectorAll('.mt-misses li')).toHaveLength(3);
    expect(shell.openItem).toHaveBeenCalledWith('acme/web#12');
  });

  it('says so when nobody found a problem in the period', async () => {
    // Arrange
    show(<Work />);
    await screen.findByText(/Últimos 30 días/);

    // Act
    fireEvent.click(screen.getByText('7 días'));

    // Assert
    expect(await screen.findByText('Nadie encontró un problema en este período. Hubo 1 pedido de otro tipo.')).toBeTruthy();
  });
});

describe('Métricas → Suscripción, in React', () => {
  it('draws each account, and one when chosen; the account opens Ajustes', async () => {
    const { container } = show(<Subscription />);
    await waitFor(() => expect(container.querySelectorAll('.su-acc')).toHaveLength(2));
    fireEvent.change(container.querySelector('#su-cuenta')!, { target: { value: 'personal' } });
    expect(container.querySelectorAll('.su-acc')).toHaveLength(1);
    // Only the quota: the week, its projection, the weeks before and the 5-hour windows.
    expect([...container.querySelectorAll('.su-tiles .tile .l')].map((e) => e.textContent)).toEqual([
      'Esta semana',
      'Proyección',
      'Aprovechamiento',
      'Ventanas de 5 h',
    ]);
    fireEvent.click(screen.getAllByText('Ver la cuenta')[0]);
    expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'tienda/claude');
    expect(asked).toEqual(['/api/metrics/subscription?workspace=tienda']);
    fireEvent.click(screen.getByRole('tab', { name: 'Trabajo' }));
    expect(shell.openMetrics).toHaveBeenCalledWith('trabajo');
  });

  it('says when another workspace uses the account too, naming only the ones the session sees', async () => {
    // Act
    const { container } = show(<Subscription />);

    // Assert
    await waitFor(() => expect(container.querySelector('.su-shared')).not.toBeNull());
    expect(container.querySelectorAll('.su-shared')).toHaveLength(1);
    expect(container.querySelector('.su-shared')!.textContent).toBe('Esta cuenta la usan también Oficina y otro workspace: la cuota es de todos.');
  });
});

describe('Métricas → Pedidos, in React (#428)', () => {
  it("reads all the workspace's repos when the one chosen is another workspace's", async () => {
    // Arrange
    keepView('mt.repo', 'acme/oficina');

    // Act
    show(<RequestMetrics />);

    // Assert
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatch(/^\/api\/metrics\/requests\?workspace=tienda&days=\d+$/);
  });

  it('downloads the whole table of the team and of the accounts as CSV, its times in hours (#1146)', async () => {
    // Arrange
    const made: Array<{ name: string; blob: Blob }> = [];
    let blob = new Blob();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => ((blob = b), 'blob:csv'), revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      made.push({ name: this.download, blob });
    });
    show(<RequestMetrics />);
    const buttons = await screen.findAllByRole('button', { name: 'Descargar CSV' });

    // Act
    buttons.forEach((b) => fireEvent.click(b));
    click.mockRestore();

    // Assert
    const [team, accounts] = await Promise.all(made.map(async ({ blob }) => (await blob.text()).replace('\uFEFF', '').split('\r\n')));
    expect(made.map((f) => f.name)).toEqual([
      expect.stringMatching(/^ronin-pedidos-personas-tienda-\d+-dias\.csv$/),
      expect.stringMatching(/^ronin-pedidos-cuentas-tienda-\d+-dias\.csv$/),
    ]);
    expect(team![0]).toBe('Persona,Decisiones,Tarda en decidir (h),Grandes abiertos,El más viejo (h),Grandes cerrados,Mediana (h),Mensajes,Prioridad quitada');
    expect(team).toHaveLength(REQUESTS['30'].team.length + 1);
    expect(accounts).toHaveLength(REQUESTS['30'].accounts.length + 1);
  });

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
    expect(asked.at(-1)).toBe('/api/metrics/requests?workspace=tienda&days=30');
    fireEvent.click(screen.getByRole('tab', { name: 'Trabajo' }));
    expect(shell.openMetrics).toHaveBeenCalledWith('trabajo');
  });
});

describe('Métricas → Autonomía, in React (#739)', () => {
  it('says per scope how far it is from being ready, with the cases that fail it, each one opening its request or change', async () => {
    const { container } = show(<Autonomy />);

    await waitFor(() => expect(screen.getByText('¿Listo para menos revisión?')).toBeTruthy());

    const a1 = container.querySelector('[data-ready="backoffice A1"]')!;
    expect(a1.textContent).toContain('14 de 15');
    expect(a1.textContent).toContain('12 de 14 · 86 %');
    expect(a1.textContent).toContain('4 de 5 · 80 %');
    expect(a1.textContent).toContain('6 esperan la decisión de un dev');
    expect(a1.textContent).toContain('El total en negrita');
    expect(container.querySelector('[data-ready="backoffice A4"]')).toBeNull();
    expect(screen.getByText('Listo para subir')).toBeTruthy();
    // Only numbers here: the level is set in the workspace's settings.
    expect(screen.queryByRole('combobox', { name: /Nivel de/ })).toBeNull();
    fireEvent.click(within(a1 as HTMLElement).getByText('Cambiar el nivel en Ajustes ›'));
    expect(shell.openSettings).toHaveBeenCalledWith('workspaces', 'tienda/autonomia');
    fireEvent.click(within(a1 as HTMLElement).getByText('P-8'));
    expect(shell.openRequest).toHaveBeenCalledWith(8);
    // The estimate against the diff, and what merged, each opening its change.
    expect(screen.getByText('¿Se estima bien el tamaño?')).toBeTruthy();
    expect(screen.getAllByText('El total en negrita').length).toBeGreaterThan(1);
    fireEvent.click(screen.getAllByText('#40')[0]);
    expect(shell.openItem).toHaveBeenCalledWith('acme/tienda#40');
    expect(screen.getByText('zona compartida: packages/ui/** · fuera de la propuesta: packages/ui/**, packages/ui/Table.tsx')).toBeTruthy();
    expect(asked).toContain('/api/metrics/autonomy?workspace=tienda&days=30');
    // The proposal's cases, by their titles.
    expect(screen.getByText('Botón azul en la tienda')).toBeTruthy();
    // What the periodic review proposed: a guideline becomes an issue.
    expect(screen.getByText('Tres rechazos por color.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir un issue' }));
    await waitFor(() => expect(levelsSet.at(-1)).toEqual({ proposal: { action: 'apply' } }));
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Listo: el issue quedó abierto en el repositorio del producto.'));
    fireEvent.click(screen.getByRole('tab', { name: 'Pedidos' }));
    expect(shell.openMetrics).toHaveBeenCalledWith('pedidos');
  });
});
