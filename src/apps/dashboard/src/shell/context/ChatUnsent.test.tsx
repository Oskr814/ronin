// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { prChangesKey } from '@apps/dashboard/src/pages/item/files/changes.js';
import { S } from '../state/store.js';
import { detailQuery } from '../state/reading.js';
import { ChatUnsent } from './ChatUnsent.js';

// The changes not sent, in the chat: how many and «Ver» (#1280). They are
// sent from Archivos, and only there. Invented data.

const ITEM = 'acme/tienda#7';
const change = {
  id: '1',
  headSha: 'a41c9e2',
  path: null,
  from: null,
  to: null,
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

const show = () =>
  showPage(<ChatUnsent item={ITEM} />, {
    data: [
      [detailQuery(ITEM).queryKey as unknown[], { pr: { number: 7, state: 'OPEN' } }],
      [prChangesKey(ITEM), { changes: [change], actions: [], owner: 'ana-dev', kept: null }],
    ],
  });

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  S.chat.view = 'side';
  S.chat.over = false;
  vi.unstubAllGlobals();
});

describe('the unsent changes in the chat', () => {
  it('says how many there are, and leaves sending and discarding to Archivos', () => {
    // Act
    show();

    // Assert
    expect(screen.getByText('1 cambio sin enviar')).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Ver']);
  });

  it('opens Archivos, out from under a chat that covers the page', () => {
    // Arrange
    show();
    S.chat.over = true;

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ver' }));

    // Assert
    expect(S.doc[ITEM]).toBe('files');
    expect(S.chat.over).toBe(false);
  });

  it('brings a chat over the whole center back to its side', () => {
    // Arrange
    show();
    S.chat.view = 'full';

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ver' }));

    // Assert
    expect(S.chat.view).toBe('side');
  });
});
