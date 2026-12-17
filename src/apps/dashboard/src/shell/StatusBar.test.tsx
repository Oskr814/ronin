// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testSnapshot } from '../test-shell.js';
import { StatusBar } from './StatusBar.js';

// What the right column told without an item open, in the bar's dropdowns (#1078).

const NOW = Date.parse('2026-10-21T15:00:00Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const SNAP = testSnapshot({
  repos: ['acme/tienda', 'acme/web'],
  runner: {
    slots: { used: 1, limit: 4, repos: [{ repo: 'acme/tienda', used: 1, limit: 2 }] },
    queue: [],
    tick: { slow: [], lastTickAt: iso(3), lastTickDurationMs: 4000, lastEventAt: iso(5) },
    host: null,
  },
  previews: [
    { repo: 'acme/tienda', prNumber: 42, appName: 'tienda', url: 'https://preview.example.com', preparing: false },
    { repo: 'acme/web', prNumber: 7, appName: 'web', url: 'https://preview.example.com:8443', preparing: true },
  ],
  linear: [
    {
      repo: 'acme/tienda',
      workspace: 'acme',
      fetchedAt: iso(2),
      cycle: { team: 'TND', name: '', number: 7, startsAt: iso(5000), endsAt: iso(-5000) },
      planning: { projects: [], cycles: [] },
    },
  ],
  github: [
    { repo: 'acme/tienda', fetchedAt: iso(1) },
    { repo: 'acme/web', fetchedAt: iso(9), error: 'no respondió' },
  ],
} as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
});

// The bar reads the snapshot from the cache as it's drawn, as the shell's parts do.
const show = () => showPage(<StatusBar />, { snap: SNAP });

describe('the status bar', () => {
  it('opens the runner from the tick, with what it reads of GitHub and Linear', () => {
    show();

    fireEvent.click(screen.getByRole('button', { name: /tick hace 3m/ }));
    const told = screen.getByRole('dialog', { name: 'Runner' }).textContent;

    expect(told).toContain('tienda: 1 de 2');
    expect(told).toContain('duró 4 s');
    expect(told).toContain('Último eventohace 5m');
    expect(told).toContain('Linear · tienda');
    expect(told).toContain('acme (equipo TND)');
    expect(told).toContain('tiendaleído hace 1m');
    expect(told).toContain('no se pudo leer: no respondió, datos de hace 9m');
  });

  it('opens which previews are up from how many there are, and closes with a click outside', () => {
    show();

    fireEvent.click(screen.getByRole('button', { name: /previews 2/ }));
    const dialog = screen.getByRole('dialog', { name: 'Previews arriba' });
    const told = dialog.textContent;
    const link = dialog.querySelector('a')?.getAttribute('href');
    fireEvent.click(document.body);

    expect(told).toContain('tienda con #42');
    expect(told).toContain('web, preparando datos');
    expect(link).toBe('https://preview.example.com');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
