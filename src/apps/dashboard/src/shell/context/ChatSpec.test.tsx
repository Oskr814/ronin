// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The one chat of a spec and its parts (#1209), with invented data: spec #14,
// its first part merged (#15) and the second in progress (#16).
const AT = '2026-12-01T15:00:00Z';
const REPO = 'northwind/shoppingcart';
const row = (number: number, title: string, github = 'open') => ({
  id: `${REPO}#${number}`,
  repo: REPO,
  number,
  kind: 'issue',
  title,
  status: 'waiting',
  github,
  runs: 0,
  listed: true,
});
const SNAP = {
  me: 'ana-dev',
  access: { admin: true, repos: [] },
  ronin: 'ronin-bot',
  portalAdmin: true,
  pedidos: [],
  pedidosTotal: 0,
  reunionesPorRevisar: 0,
  repos: [REPO],
  runner: { slots: { used: 0, limit: 4, repos: [] }, queue: [], tick: { slow: [] }, host: null },
  usage: [],
  items: [row(14, 'Historial de pedidos'), row(15, 'Lista de pedidos', 'completed'), row(16, 'Filtros'), row(31, 'Otro issue')],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};
const part = (key: string, title: string, says: string, more: Record<string, unknown> = {}) => ({
  key,
  name: key === 'spec' ? 'Spec' : `Parte ${key}`,
  title,
  says,
  state: 'current',
  open: false,
  closed: false,
  page: `${REPO}#${key === 'spec' ? 14 : 14 + Number(key)}`,
  items: [],
  messages: 0,
  ...more,
});
const message = (conversation: string, n: number, key: string, login: string | null, text: string, more: Record<string, unknown> = {}) => ({
  id: `${conversation}:${n}`,
  n,
  conversation,
  part: key,
  author: login ?? 'ronin',
  login,
  fromAgent: login === null,
  at: AT,
  text,
  status: 'done',
  replyTo: null,
  ...more,
});
const view = (more: Record<string, unknown> = {}) => ({
  id: 'c2',
  kind: 'item',
  title: null,
  repo: REPO,
  branch: 'ronin/14/slice-2',
  canWrite: true,
  messages: [],
  actions: [],
  more: false,
  unread: false,
  session: { mode: 'ask', model: '', effort: '', context: null, working: null, waiting: null },
  options: {
    models: [],
    skills: [],
    context: { compact: false, clear: false },
    change: { allowed: true, reason: null },
    files: { max: 5, maxBytes: 1024, types: ['.png'] },
  },
  ...more,
});
const thread = (here: string) => ({
  item: `${REPO}#14`,
  title: 'Historial de pedidos',
  total: 2,
  here,
  current: '2',
  parts: [
    part('spec', 'Historial de pedidos', 'aprobado', { state: 'approved', closed: true }),
    part('1', 'Lista de pedidos', 'mergeada', { state: 'merged', closed: true, messages: 2 }),
    part('2', 'Filtros', 'en curso', { open: true }),
  ],
  conversations: ['c1', 'c2'],
});

const chats: Record<string, unknown> = {};
const posts: Array<{ path: string; body: unknown }> = [];
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  posts.length = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      if (init?.method === 'POST') {
        posts.push({ path: url.pathname, body: init.body });

        return json({ ok: true });
      }
      if (url.pathname === '/api/snapshot') return json(SNAP);
      if (url.pathname === '/api/follows') return json({ follows: [] });
      if (url.pathname === '/api/chat/part')
        return json({
          summary: 'La lista muestra 20 pedidos por página.',
          messages: [message('c1', 1, '1', 'ana-dev', 'Muestra 20 por página'), message('c1', 2, '1', null, 'Listo, de a 20.')],
          actions: [],
        });
      if (url.pathname === '/api/chat') return json(chats[url.searchParams.get('item') ?? ''] ?? view({ id: null }));
      if (/^\/api\/items\/[^/]+$/.test(url.pathname)) return json({ runs: [] });

      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(number: number) {
  history.replaceState(null, '', `/${REPO}/issues/${number}`);
  const { Shell } = await import('../Shell.js');
  const { queryClient } = await import('../state.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('.ctx .cmeta')).not.toBeNull());
}
const textsOf = (selector: string) => [...document.querySelectorAll(selector)].map((e) => e.textContent?.replace(/\s+/g, ' ').trim());

describe("a spec's chat (#1209)", () => {
  it('has the spec as its title, a line for each closed part, and where it is written from under the box', async () => {
    // Arrange
    chats[`${REPO}#16`] = view({ thread: thread('2'), messages: [message('c2', 1, '2', 'ana-dev', 'Incluye el último día')] });

    // Act
    await open(16);

    // Assert
    expect(textsOf('.ctx-title')).toEqual(['Historial de pedidos #14']);
    expect(textsOf('.chat-part')).toEqual([
      expect.stringMatching(/Spec · Historial de pedidossin mensajes#14 →$/),
      expect.stringMatching(/Parte 1 · Lista de pedidos2 mensajes#15 →$/),
    ]);
    expect(textsOf('.chat-mark.now')).toEqual(['Parte 2 de 2 · Filtros']);
    expect(textsOf('.cmeta .at .t')).toEqual(['Parte 2 de 2 · en curso']);
    expect(document.querySelector('.cmeta')?.textContent).not.toContain('slice-2');
    expect(document.querySelector('.ref.at')).toBeNull();
  });

  it('unfolds a closed part with its summary and what was said, and its number goes to its page', async () => {
    // Arrange
    chats[`${REPO}#16`] = view({ thread: thread('2') });
    chats[`${REPO}#15`] = view({ id: 'c1', thread: thread('1') });
    await open(16);

    // Act
    fireEvent.click(screen.getByRole('button', { name: /Parte 1 · Lista de pedidos/ }));
    await screen.findByText('Muestra 20 por página');
    const summary = textsOf('.chat-part .sum');
    fireEvent.click(screen.getByRole('link', { name: /#15/ }));

    // Assert
    expect(summary).toEqual(['Resumen: La lista muestra 20 pedidos por página.']);
    await waitFor(() => expect(textsOf('.cmeta .at .t')).toEqual(['Parte 1 de 2 · mergeada']));
    await waitFor(() => expect(location.pathname).toBe(`/${REPO}/issues/15`));
    expect(textsOf('.ctx-title')).toEqual(['Historial de pedidos #14']);
  });

  it('folds what was said in a part that goes on, on the page of another', async () => {
    // Arrange: it's written to the second from its page, and this is the first's.
    const at = thread('1');
    at.parts[2]!.messages = 1;
    chats[`${REPO}#15`] = view({ id: 'c1', thread: at });

    // Act
    await open(15);

    // Assert
    expect(textsOf('.chat-part .t')).toEqual(['Spec · Historial de pedidos', 'Parte 1 · Lista de pedidos', 'Parte 2 · Filtros']);
    expect(document.querySelector('.chat-mark.now')).toBeNull();
  });

  it('starts clean once its part closes: what it had on screen is folded, not kept above what comes later', async () => {
    // Arrange: the second goes on, with two messages; then it closes, and something else is asked there.
    const { chatKey } = await import('@apps/dashboard/src/lib/chat/api.js');
    const said = [message('c2', 1, '2', 'ana-dev', 'Incluye el último día'), message('c2', 2, '2', null, 'Listo.')];
    const later = message('c2', 3, '2', 'ana-dev', '¿Y los cancelados?');
    const bubbles = () => textsOf('.ctx .msg .bubble');
    chats[`${REPO}#16`] = view({ thread: thread('2'), messages: [...said, later] });
    await open(16);
    const before = bubbles();
    const ended = thread('2');
    Object.assign(ended.parts[2]!, { state: 'merged', says: 'mergeada', closed: true, open: false, messages: 2 });
    chats[`${REPO}#16`] = view({ thread: ended, messages: [later] });

    // Act
    const { queryClient } = await import('../state.js');
    await queryClient.invalidateQueries({ queryKey: chatKey(`${REPO}#16`) });

    // Assert
    expect(before).toHaveLength(3);
    await waitFor(() => expect(bubbles()).toEqual(['¿Y los cancelados?']));
  });

  it('goes to another part from the line under the box', async () => {
    // Arrange
    chats[`${REPO}#16`] = view({ thread: thread('2') });
    chats[`${REPO}#15`] = view({ thread: thread('1') });
    await open(16);

    // Act
    fireEvent.click(screen.getByRole('button', { name: /^La página desde la que escribes/ }));
    const options = screen.getAllByRole('menuitemradio').map((o) => [o.querySelector('b')?.textContent, o.getAttribute('aria-checked')]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Parte 1/ }));

    // Assert
    expect(options).toEqual([
      ['Spec · Historial de pedidos', 'false'],
      ['Parte 1 · Lista de pedidos', 'false'],
      ['Parte 2 · Filtros', 'true'],
    ]);
    await waitFor(() => expect(location.pathname).toBe(`/${REPO}/issues/15`));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers to go to the part in progress from a closed one, also while it is talked over there', async () => {
    // Arrange
    const button = () => screen.queryByRole('button', { name: 'Ir a la parte 2' });
    chats[`${REPO}#16`] = view({ thread: thread('2') });
    chats[`${REPO}#15`] = view({ thread: thread('1'), messages: [message('c1', 3, '1', 'ana-dev', '¿Cuántos por página?')] });
    chats[`${REPO}#14`] = view({ thread: thread('spec') });

    // Act
    await open(15);
    const talked = button();
    cleanup();
    vi.resetModules();
    await open(14);
    const offered = screen.getByText('La parte 2 está en curso');
    fireEvent.click(button()!);

    // Assert
    expect(talked).toBeTruthy();
    expect(offered).toBeTruthy();
    await waitFor(() => expect(location.pathname).toBe(`/${REPO}/issues/16`));
    await waitFor(() => expect(button()).toBeNull());
  });

  it('is only the item under the box of one that is no spec’s', async () => {
    // Act
    await open(31);

    // Assert
    expect(textsOf('.cmeta .at .t')).toEqual(['#31 · abierto']);
    expect(document.querySelector('.ctx-title')).toBeNull();
  });
});
