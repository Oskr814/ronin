// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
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
const show = (view: unknown) => showPage(<ChangesPanel item="i1" repo="acme/tienda" can />, { data: [[prChangesKey('i1'), view]] });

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
    const { container } = show({ changes: [], actions: [], owner: null, keepsAt: null });

    // Assert
    expect(container.querySelector('.chg-panel')).toBeNull();
  });

  it('lists them with their actions, and has no box to ask for another', () => {
    // Act
    const { container } = show({ changes: [change({})], actions: [], owner: 'ana-dev', keepsAt: null });

    // Assert
    expect(container.querySelector('.chg-panel')?.textContent).toContain('El botón en naranja');
    expect(container.querySelector('.chg-panel textarea')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enviar…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deshacer el último' })).toBeTruthy();
  });
});
