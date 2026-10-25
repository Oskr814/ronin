// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Update } from '../api.js';
import { Updates, UpdateView } from './Updates.js';

const UPDATE: Update = {
  repo: 'acme/app', tag: 'v1.0.2', at: '2026-10-22T10:00:00Z', written: true, mine: 1,
  title: 'Filtrar los pedidos por cliente', description: 'En Pedidos, un filtro nuevo por cliente.',
  apps: [{ app: 'backoffice', name: 'Backoffice', color: '#7c3aed' }],
  sections: [
    { section: 'nuevo', items: [
      { title: 'Filtrar por cliente', text: 'En Pedidos, arriba.', app: 'backoffice', mine: true, images: ['/api/portal/updates/acme/app/v1.0.2/images/1-1.png', '/i/2.png', '/i/3.png'] },
      { title: 'Exportar a Excel', text: 'Desde la lista.', app: 'backoffice', mine: false, images: [] },
    ] },
    { section: 'correcciones', items: [{ title: 'Corregir el total', text: 'Ya no suma dos veces.', app: 'backoffice', mine: false, images: [] }] },
  ],
};
const SINGLE: Update = {
  ...UPDATE, tag: 'v1.0.3', mine: 0, title: 'Buscar por varias palabras', description: 'El buscador ahora acepta varias palabras.',
  sections: [{ section: 'otros', items: [{ title: 'Buscar por palabras', text: 'Trae lo que tiene todas las palabras, en cualquier orden.', app: 'backoffice', mine: false, images: ['/i/1.png'] }] }],
};
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
    const path = String(url);
    const body = path.endsWith('/updates') ? [UPDATE] : path.includes('/updates/acme/app/v1.0.3') ? SINGLE : path.includes('/updates/acme/app/') ? UPDATE : { error: 'no existe' };
    return new Response(JSON.stringify(body), { status: 'error' in body ? 404 : 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

describe('Novedades (#462)', () => {
  it('lists the updates with their summary, and says which bring something of theirs; opened, none is new anymore', async () => {
    const onOpen = vi.fn();
    wrap(<Updates onMenu={() => {}} onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole('button', { name: /Filtrar los pedidos por cliente/ }));
    expect(screen.getByText('En Pedidos, un filtro nuevo por cliente.')).toBeTruthy();
    expect(screen.getByText('Backoffice')).toBeTruthy();
    expect(screen.getByText('v1.0.2')).toBeTruthy();
    expect(screen.getByText('Tu pedido')).toBeTruthy();
    expect(onOpen).toHaveBeenCalledWith('/novedades/acme/app/v1.0.2');
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/updates/seen') && init?.method === 'POST')).toBe(true);
  });

  it('shows one as the old changelog did: by section, a timeline, its screenshots to zoom, and what they asked for marked', async () => {
    const onZoom = vi.fn();
    wrap(<UpdateView repo="acme/app" tag="v1.0.2" onMenu={() => {}} onBack={() => {}} onZoom={onZoom} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Filtrar los pedidos por cliente' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Nuevo', 'Correcciones']);
    const mine = screen.getByText('Filtrar por cliente').closest('li')!;
    expect(mine.className).toBe('is-mine');
    expect(mine.textContent).toContain('Tu pedido');
    expect(screen.getByText('Exportar a Excel').closest('li')!.textContent).not.toContain('Tu pedido');
    // Two shown, the third behind "+1"; any opens the zoom.
    expect(mine.querySelectorAll('img')).toHaveLength(2);
    expect(mine.textContent).toContain('+1');
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar la captura 1 de 3' }));
    expect(onZoom).toHaveBeenCalledWith('/api/portal/updates/acme/app/v1.0.2/images/1-1.png');
  });


  // The conversation's own messages are .msg.mine: a bare .mine rule turned
  // their bubble into a green pill.
  it('labels what is theirs with a class of its own', async () => {
    wrap(<UpdateView repo="acme/app" tag="v1.0.2" onMenu={() => {}} onBack={() => {}} onZoom={() => {}} />);
    expect((await screen.findByText('Tu pedido')).className).toBe('up-tag');
    expect(readFileSync('src/apps/portal/public/portal.css', 'utf8')).not.toMatch(/(^|[\s,}])\.mine\b/m);
  });

  // Its headline and summary would only repeat the change.
  it('with a single change, shows its text and screenshots, without a section', async () => {
    wrap(<UpdateView repo="acme/app" tag="v1.0.3" onMenu={() => {}} onBack={() => {}} onZoom={() => {}} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Buscar por varias palabras' })).toBeTruthy();
    expect(screen.getByText('Trae lo que tiene todas las palabras, en cualquier orden.')).toBeTruthy();
    expect(screen.queryByText('El buscador ahora acepta varias palabras.')).toBeNull();
    expect(screen.queryByText('Buscar por palabras')).toBeNull();
    expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0);
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });

  it('says so when it is not theirs or not there', async () => {
    wrap(<UpdateView repo="otro/repo" tag="v1" onMenu={() => {}} onBack={() => {}} onZoom={() => {}} />);
    expect(await screen.findByText('Esta actualización no existe o no es de tus aplicaciones.')).toBeTruthy();
  });
});
