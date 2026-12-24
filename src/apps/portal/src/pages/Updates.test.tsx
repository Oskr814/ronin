// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change } from '../api.js';
import { Updates } from './Updates.js';

const bo = { app: 'backoffice', name: 'Backoffice', color: '#7c3aed' };
const tienda = { app: 'tienda', name: 'Tienda', color: '#2563eb' };
const change = (over: Partial<Change>): Change => ({
  repo: 'acme/app',
  tag: 'v1.0.2',
  at: '2026-10-22T10:00:00Z',
  app: bo,
  title: 'Un cambio',
  fix: false,
  mine: false,
  images: [],
  ...over,
});
const CHANGES: Change[] = [
  change({
    title: 'Filtrar por cliente',
    text: 'En Pedidos, arriba.',
    mine: true,
    images: ['/api/portal/updates/acme/app/v1.0.2/images/1-1.png', '/i/2.png', '/i/3.png'],
  }),
  change({ title: 'Corregir el total', text: 'Ya no suma dos veces.', fix: true, app: tienda }),
  change({ tag: 'v1.0.1', at: '2026-10-20T10:00:00Z', title: 'Exportar a Excel', text: 'Desde la lista.' }),
];
let seenPosted = false;
beforeEach(() => {
  seenPosted = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = String(url);
      if (path.endsWith('/updates/seen') && init?.method === 'POST') seenPosted = true;
      const body = path.endsWith('/updates') ? { changes: CHANGES, seenAt: '2026-10-21T00:00:00Z' } : { updates: 0 };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const wrap = (node: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

describe('Novedades (#462)', () => {
  it('one list of changes by day, without versions: app, fixes, what is theirs, screenshots to zoom; opened, nothing is new anymore', async () => {
    const onZoom = vi.fn();
    wrap(<Updates onMenu={() => {}} onZoom={onZoom} />);
    const mine = (await screen.findByText('Filtrar por cliente')).closest('article')!;
    expect(mine.textContent).toContain('Backoffice');
    expect(mine.textContent).toContain('Tu pedido');
    expect(mine.querySelectorAll('img')).toHaveLength(2);
    expect(mine.textContent).toContain('+1');
    expect(screen.getByText('Corregir el total').closest('article')!.textContent).toContain('Corrección');
    expect(screen.queryByText(/v1\.0\./)).toBeNull();
    expect(screen.getAllByText(/de octubre/)).toHaveLength(2);
    // Their last visit was on the 21st: the line goes after the 22nd's changes.
    const since = screen.getByText('Hasta aquí lo que salió desde tu última visita');
    expect(since.previousElementSibling?.textContent).toContain('Corregir el total');
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar la captura 1 de 3' }));
    expect(onZoom).toHaveBeenCalledWith('/api/portal/updates/acme/app/v1.0.2/images/1-1.png');
    await waitFor(() => expect(seenPosted).toBe(true));
  });

  it('filters by app and by their requests', async () => {
    wrap(<Updates onMenu={() => {}} onZoom={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tienda' }));
    expect(screen.queryByText('Filtrar por cliente')).toBeNull();
    expect(screen.getByText('Corregir el total')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Todas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Solo mis pedidos' }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tienda' }));
    expect(screen.getByText('No hay cambios con este filtro en las últimas dos semanas.')).toBeTruthy();
  });

  it('from the email, opens on that release and marks its changes; says so when it dropped off', async () => {
    const { unmount } = wrap(<Updates release={{ repo: 'acme/app', tag: 'v1.0.1' }} onMenu={() => {}} onZoom={() => {}} />);
    const lit = (await screen.findByText('Exportar a Excel')).closest('article')!;
    expect(lit.className).toContain('lit');
    await waitFor(() => expect(lit.scrollIntoView).toHaveBeenCalled());
    expect(screen.getByText('Filtrar por cliente').closest('article')!.className).not.toContain('lit');
    unmount();
    wrap(<Updates release={{ repo: 'acme/app', tag: 'v0.9' }} onMenu={() => {}} onZoom={() => {}} />);
    expect(await screen.findByText('Esa actualización ya no está en la lista: salió hace más de dos semanas.')).toBeTruthy();
  });

  // The conversation's own messages are .msg.mine: a bare .mine rule turned
  // their bubble into a green pill.
  it('labels what is theirs with a class of its own', async () => {
    wrap(<Updates onMenu={() => {}} onZoom={() => {}} />);
    expect((await screen.findByText('Tu pedido')).className).toBe('up-tag');
    expect(readFileSync('src/apps/portal/public/portal.css', 'utf8')).not.toMatch(/(^|[\s,}])\.mine\b/m);
  });
});
