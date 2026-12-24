// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { prChangesKey } from '../changes.js';
import { ChangesPanel } from './ChangesPanel.js';

// The changes asked of a PR's companion (#898), under Archivos and in the
// Preview tab: asked on lines or from the preview's chat, never here.
// Invented data.

const change = (over: object) => ({
  id: '1',
  headSha: 'a41c9e2',
  path: 'web/app.css',
  from: 3,
  to: 3,
  quote: '',
  request: 'El botón en naranja',
  status: 'done',
  reply: 'Listo.',
  subject: 'Botón naranja',
  commitSha: 'c0ffee1234',
  files: ['web/app.css'],
  error: null,
  askedBy: 'ana-dev',
  askedAt: '2026-12-08T10:00:00Z',
  page: null,
  pick: null,
  ...over,
});
const COMMITS = {
  commits: [
    { sha: 'a1b2c3d4e5', subject: 'La lista de tareas', author: 'Ana-Dev', date: '2026-12-08T09:00:00Z' },
    { sha: 'f6e5d4c3b2', subject: 'El contador', author: 'luis-dev', date: '2026-12-08T09:30:00Z' },
  ],
  unsent: [],
  more: false,
};
const show = (view: unknown) =>
  showPage(<ChangesPanel item="i1" repo="acme/tienda" can />, {
    data: [
      [prChangesKey('i1'), view],
      [['pr-commits', 'i1', 'c0ffee1|'], COMMITS],
    ],
  });
const posted = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init!.body)));

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('the changes asked of ronin, under the files', () => {
  it('is not shown while there are none', () => {
    // Act
    const { container } = show({ changes: [], actions: [], owner: null, kept: null });

    // Assert
    expect(container.querySelector('.chg-panel')).toBeNull();
  });

  it('lists them with their actions, and has no box to ask for another', () => {
    // Act
    const { container } = show({ changes: [change({})], actions: [], owner: 'ana-dev', kept: null });

    // Assert
    expect(container.querySelector('.chg-panel')?.textContent).toContain('El botón en naranja');
    expect(container.querySelector('.chg-panel textarea')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Acciones ▾' }));
    expect(screen.getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Deshacer el último', 'Descartar']);
  });

  it('sends them into the last commit of the PR by default, saying what it rewrites (#1028)', async () => {
    // Arrange
    show({ changes: [change({})], actions: [], owner: 'ana-dev', kept: null });

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    const into = screen.getByRole('radio', { name: 'Dentro de un commit del pull request' }) as HTMLInputElement;
    const said = document.querySelector('.chg-how .sub')?.textContent;
    fireEvent.change(screen.getByRole('combobox', { name: 'Commit' }), { target: { value: 'a1b2c3d4e5' } });
    const rewriting = document.querySelector('.chg-how .sub')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Enviar al pull request' }));

    // Assert
    expect(into.checked).toBe(true);
    expect(said).toContain('Es el último: se reescribe ese commit.');
    expect(rewriting).toContain('Se reescriben ese commit y los 1 que vienen después.');
    expect(rewriting).toContain('También cambia el sha de commits de luis-dev.');
    await waitFor(() => expect(posted()).toEqual([{ action: 'send', how: { into: 'a1b2c3d4e5' } }]));
  });

  it('shows the ones ronin kept apart until their owner brings them back (#1028)', async () => {
    // Arrange
    const kept = { branch: 'feature-vivo', why: 'fix-findings ronin/7/slice-1' };
    show({ changes: [change({ status: 'kept' })], actions: [], owner: null, kept });

    // Act
    const panel = document.querySelector('.chg-panel')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Traer de vuelta' }));

    // Assert
    expect(panel).toContain('1 apartado en otra rama');
    expect(panel).toContain('El taller hizo falta para otra corrida: el cambio sin enviar quedó en la rama feature-vivo.');
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Descartar' })).toBeTruthy();
    await waitFor(() => expect(posted()).toEqual([{ action: 'bring' }]));
  });
});
