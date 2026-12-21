// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// An issue created from the chat of the workspace (#1146): its own chat
// starts saying which of the person's conversations it came from, and
// leads there, without bringing anything said in it. Invented data.
const AT = '2026-12-01T15:00:00Z';
const SNAP = {
  me: 'ana-dev',
  access: { admin: true, repos: [] },
  ronin: 'ronin-bot',
  portalAdmin: true,
  pedidos: [],
  pedidosTotal: 0,
  reunionesPorRevisar: 0,
  repos: ['northwind/shoppingcart'],
  runner: { slots: { used: 0, limit: 4, repos: [] }, queue: [], tick: { slow: [] }, host: null },
  usage: [],
  items: [
    {
      id: 'northwind/shoppingcart#57',
      repo: 'northwind/shoppingcart',
      number: 57,
      kind: 'issue',
      title: 'Horarios de retiro',
      status: 'open',
      runs: 0,
      listed: true,
    },
  ],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};
const OPTIONS = {
  models: [],
  skills: [],
  context: { compact: false, clear: false },
  change: { allowed: true, reason: null },
  files: { max: 5, maxBytes: 1024, types: ['.png'] },
};
const view = (more: Record<string, unknown> = {}) => ({
  id: null,
  kind: 'item',
  title: null,
  repo: 'northwind/shoppingcart',
  branch: null,
  canWrite: true,
  messages: [],
  actions: [],
  blocked: null,
  more: false,
  unread: false,
  session: { mode: 'ask', model: '', effort: '', context: null, working: null, waiting: null },
  options: OPTIONS,
  ...more,
});
const ORIGIN = { conversation: 'c7', title: 'Ideas para el retiro' };
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

let origin: unknown;
let itemChat: ReturnType<typeof view>;
const reads: string[] = [];

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  origin = ORIGIN;
  itemChat = view();
  reads.length = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      if (url.pathname === '/api/snapshot') return json(SNAP);
      if (url.pathname === '/api/chat') {
        reads.push(url.search);

        return json(url.searchParams.get('conversation') === 'c7' ? view({ id: 'c7', kind: 'workspace', title: ORIGIN.title }) : itemChat);
      }
      if (/^\/api\/items\/[^/]+$/.test(url.pathname)) {
        reads.push('item');

        return json({ runs: [], commands: [], ...(origin ? { origin } : {}) });
      }

      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(path: string) {
  history.replaceState(null, '', path);
  const { Shell } = await import('../Shell.js');
  const { queryClient } = await import('../state.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('#shell:not([hidden])')).not.toBeNull());
}
const line = () => screen.queryByRole('button', { name: 'Salió de tu conversación «Ideas para el retiro»' });

describe('the conversation an issue came from, in its chat (#1146)', () => {
  it('says it under the title of an empty chat, and opens it on Hoy', async () => {
    // Arrange
    await open('/northwind/shoppingcart/issues/57');
    await screen.findByRole('heading', { name: '¿Qué hacemos con #57?' });

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Salió de tu conversación «Ideas para el retiro»' }));

    // Assert
    await waitFor(() => expect(reads).toContain('?conversation=c7'));
    expect(location.pathname).toBe('/');
  });

  it('starts the history with it, before any message, and brings none of that conversation', async () => {
    // Arrange
    itemChat = view({
      id: 'c1',
      messages: [{ id: '1', n: 1, author: 'ana-dev', login: 'ana-dev', fromAgent: false, at: AT, text: '¿Por dónde empiezo?', status: 'done', replyTo: null }],
    });

    // Act
    await open('/northwind/shoppingcart/issues/57');
    await screen.findByText('¿Por dónde empiezo?');
    const mark = await waitFor(() => line()!);

    // Assert
    expect(mark.compareDocumentPosition(screen.getByText('¿Por dónde empiezo?')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reads.filter((q) => q.includes('conversation='))).toEqual([]);
  });

  it('says nothing to whoever it isn’t theirs', async () => {
    // Arrange
    origin = null;

    // Act
    await open('/northwind/shoppingcart/issues/57');
    await screen.findByRole('heading', { name: '¿Qué hacemos con #57?' });
    await waitFor(() => expect(reads).toContain('item'));

    // Assert
    expect(line()).toBeNull();
    expect(screen.queryByText(/Salió de tu conversación/)).toBeNull();
  });
});
