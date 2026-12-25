// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The sidebar folded to a rail of icons (#1077), with invented data: a repo
// with an issue ronin works on and a blocked one.
const issue = (number: number, title: string, status: string) => ({
  id: `acme/tienda#${number}`,
  repo: 'acme/tienda',
  number,
  kind: 'issue',
  title,
  status,
  github: 'open',
  runs: 0,
  listed: true,
});
const waiting = (number: number, title: string) => ({
  ...issue(number, title, 'waiting'),
  pr: { number: number + 10, author: 'ronin-bot', isDraft: false, reviewDecision: 'REVIEW_REQUIRED', checks: [] },
});
const SNAP = {
  me: 'ana-dev',
  access: { admin: true, repos: [] },
  ronin: 'ronin-bot',
  portalAdmin: true,
  metrics: true,
  pedidos: [],
  pedidosTotal: 0,
  reunionesPorRevisar: 2,
  repos: ['acme/tienda'],
  runner: { slots: { used: 0, limit: 4, repos: [] }, queue: [], tick: { slow: [] }, host: null },
  usage: [],
  items: [issue(1, 'El total no suma el envío', 'running'), issue(2, 'Cobrar en cuotas', 'blocked'), waiting(3, 'El menú no cierra')],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = path === '/api/snapshot' ? SNAP : path === '/api/follows' ? { follows: [] } : /^\/api\/items\/[^/]+$/.test(path) ? { runs: [] } : {};

      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(path = '/') {
  history.replaceState(null, '', path);
  const { Shell } = await import('./Shell.js');
  const { queryClient } = await import('./state.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('#shell:not([hidden])')).not.toBeNull());
}
const folded = () => document.getElementById('shell')!.classList.contains('rail');
const rail = () => within(document.querySelector<HTMLElement>('.rail-col')!);
const later = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('the sidebar, folded (#1077)', () => {
  it('folds with «, shows the pages and the issues as icons, and is remembered', async () => {
    // Arrange
    await open();

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Plegar la barra lateral' }));

    // Assert
    expect(folded()).toBe(true);
    expect(localStorage.getItem('ronin-rail')).toBe('1');
    expect(
      rail()
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      'ronin: desplegar la barra lateral',
      'Hoy',
      'Pedidos del portal',
      'Reuniones (2)',
      'Métricas',
      'El total no suma el envío',
      'Cobrar en cuotas',
      'El menú no cierra',
      'Desplegar la barra lateral',
    ]);
    expect(rail().getByRole('button', { name: 'Cobrar en cuotas' }).querySelector('.dot.crit')).not.toBeNull();
  });

  it('comes back folded, opens an issue from it and unfolds', async () => {
    // Arrange
    localStorage.setItem('ronin-rail', '1');
    await open();
    const atFirst = folded();

    // Act
    fireEvent.click(rail().getByRole('button', { name: 'Cobrar en cuotas' }));
    await waitFor(() => expect(location.pathname).toBe('/acme/tienda/issues/2'));
    const current = rail().getByRole('button', { name: 'Cobrar en cuotas' }).getAttribute('aria-current');
    fireEvent.click(rail().getByRole('button', { name: 'Desplegar la barra lateral' }));

    // Assert
    expect([atFirst, current, folded()]).toEqual([true, 'true', false]);
    expect(localStorage.getItem('ronin-rail')).toBe('0');
  });

  it("shows Ajustes' sections in Ajustes", async () => {
    localStorage.setItem('ronin-rail', '1');

    await open('/ajustes');

    expect(rail().getByRole('button', { name: 'Volver al tablero' })).toBeTruthy();
    expect(rail().queryByRole('button', { name: 'Hoy' })).toBeNull();
  });

  it.each(['/', '/acme/tienda/issues/1'])('folds and unfolds with the key [, at %s', async (path) => {
    // Arrange
    await open(path);

    // Act
    fireEvent.keyDown(document.body, { key: '[' });
    await waitFor(() => expect(folded()).toBe(true));
    fireEvent.keyDown(document.body, { key: '[' });

    // Assert
    await waitFor(() => expect(folded()).toBe(false));
  });

  it.each(['/', '/acme/tienda/issues/1'])('leaves the sidebar as it was with [p, quick or slow, at %s', async (path) => {
    // Arrange
    await open(path);

    // Act
    fireEvent.keyDown(document.body, { key: '[' });
    fireEvent.keyDown(document.body, { key: 'p' });
    await later(350);
    const quick = folded();
    fireEvent.keyDown(document.body, { key: '[' });
    await waitFor(() => expect(folded()).toBe(true));
    fireEvent.keyDown(document.body, { key: 'p' });

    // Assert
    expect(quick).toBe(false);
    expect(folded()).toBe(false);
    expect(location.pathname).toBe('/acme/tienda/issues/3');
  });

  it("doesn't fold while something is written", async () => {
    await open();
    const search = screen.getByRole('textbox', { name: 'Buscar' });

    search.focus();
    fireEvent.keyDown(search, { key: '[' });
    await later(350);

    expect(folded()).toBe(false);
  });
});
