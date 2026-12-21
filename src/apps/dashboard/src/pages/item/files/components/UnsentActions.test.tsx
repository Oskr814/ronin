// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { prChangesKey } from '../changes.js';
import { UnsentActions } from './UnsentActions.js';

// What's done with the unsent changes from a bar (Archivos' and the chat's,
// #1028): while it goes, the spinner beside what it does (#1262).
// Invented data.

const change = {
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
};
const action = (what: string, status: string) => ({
  id: 'a1',
  action: what,
  status,
  error: null,
  result: null,
  askedBy: 'ana-dev',
  askedAt: '2026-12-08T10:05:00Z',
});
const COMMITS = { commits: [{ sha: 'a1b2c3d4e5', subject: 'La lista de tareas', author: 'ana-dev', date: '2026-12-08T09:00:00Z' }], unsent: [], more: false };
let release: () => void = () => {};

const show = (actions: unknown[]) =>
  showPage(
    <span className="ftool">
      <UnsentActions item="i1" repo="acme/tienda" />
    </span>,
    {
      data: [
        [prChangesKey('i1'), { changes: [change], actions, owner: 'ana-dev', kept: null }],
        [['pr-commits', 'i1', 'c0ffee1|'], COMMITS],
      ],
    },
  );

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      // A send or a discard waits until the test lets it go.
      if (init?.method === 'POST') await new Promise<void>((done) => (release = done));

      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => {
  release();
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('the bar of the unsent changes', () => {
  it('says «Enviando…» with its spinner, announced, while a send goes', () => {
    // Act
    show([action('send', 'running')]);

    // Assert
    const busy = screen.getByRole('status');
    expect(busy.className).toBe('busy');
    expect(busy.textContent).toBe('Enviando…');
    expect(busy.querySelector('.dot.live')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enviar…' })).toBeNull();
  });

  it('says «Descartando…» from the click, before the action shows', async () => {
    // Arrange
    show([]);

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));

    // Assert
    expect((await screen.findByRole('status')).textContent).toBe('Descartando…');
    expect(screen.queryByRole('button', { name: 'Descartar' })).toBeNull();
  });

  it('says «Enviando…» in the box that sends them, in place of its buttons, until it is sent', async () => {
    // Arrange
    show([]);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar…' }));

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Enviar al pull request' }));

    // Assert
    await waitFor(() => expect(document.querySelector('.chg-send [role="status"]')?.textContent).toBe('Enviando…'));
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
  });
});
