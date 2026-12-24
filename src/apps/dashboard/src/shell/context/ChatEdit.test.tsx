// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The last message sent, back to the box for a moment to edit it (#1356).
// Invented data: a repo with one issue, and its conversation.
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
      id: 'northwind/shoppingcart#14',
      repo: 'northwind/shoppingcart',
      number: 14,
      kind: 'issue',
      title: 'El total no suma el envío',
      status: 'waiting',
      github: 'open',
      runs: 0,
      listed: true,
    },
  ],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};
const message = (n: number, login: string | null, text: string, more: Record<string, unknown> = {}) => ({
  id: String(n),
  n,
  author: login ?? 'ronin',
  login,
  fromAgent: login === null,
  at: AT,
  text,
  status: 'done',
  replyTo: null,
  ...more,
});
const chatView = (more: Record<string, unknown> = {}) => ({
  id: null,
  kind: 'item',
  title: null,
  repo: 'northwind/shoppingcart',
  branch: null,
  canWrite: true,
  messages: [],
  more: false,
  unread: false,
  session: { mode: 'ask', model: '', effort: '', context: null, working: null, waiting: null },
  options: {
    models: [],
    skills: [],
    context: { compact: false, clear: false },
    change: { allowed: true, reason: null },
    files: { max: 5, maxBytes: 10 * 1024 * 1024, types: ['.png', '.md'] },
  },
  ...more,
});

let chat: ReturnType<typeof chatView>;
let answerSend: (r: Response) => void;
let withdrawal: () => Response;
const posts: Array<{ path: string; body: BodyInit | null | undefined }> = [];
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  chat = chatView();
  withdrawal = () => json({ ok: true });
  posts.length = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      const path = url.pathname;
      if (init?.method === 'POST') {
        posts.push({ path, body: init.body });
        if (path === '/api/chat/messages') return new Promise<Response>((done) => (answerSend = done));
        if (path.endsWith('/withdraw')) return withdrawal();
        return json({ ok: true });
      }
      if (path === '/api/snapshot') return json(SNAP);
      if (path === '/api/follows') return json({ follows: [] });
      if (path === '/api/chat') return json(chat);
      if (/^\/api\/items\/[^/]+$/.test(path)) return json({ runs: [] });

      return json({});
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
  const { Shell } = await import('../Shell.js');
  const { queryClient } = await import('../state.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('#shell:not([hidden])')).not.toBeNull());
}
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Mensaje para ronin' });
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const withdrawn = () => posts.filter((p) => p.path.endsWith('/withdraw')).map((p) => p.path);

// Sent, and read again with its number.
async function send(text: string) {
  await open('/northwind/shoppingcart/issues/14');
  await screen.findByRole('textbox', { name: 'Mensaje para ronin' });
  write(text);
  fireEvent.keyDown(box(), { key: 'Enter' });
  chat = chatView({ id: 'c1', messages: [message(1, 'ana-dev', text, { status: 'queued' })] });
  answerSend(json({ conversation: 'c1', n: 1, editMs: 300 }, 201));
  await waitFor(() => expect(document.querySelector('.ctx .msg[data-n="1"]')).not.toBeNull());
}

describe('the message just sent', () => {
  it('goes back to the box with Esc, over what was written since', async () => {
    // Arrange
    await send('El total esta mal');
    write('Y el envío');
    chat = chatView({ id: 'c1' });

    // Act
    fireEvent.keyDown(box(), { key: 'Escape' });

    // Assert
    await waitFor(() => expect(box().value).toBe('El total esta mal\n\nY el envío'));
    expect(withdrawn()).toEqual(['/api/chat/c1/messages/1/withdraw']);
    await waitFor(() => expect(document.querySelector('.ctx .msg')).toBeNull());
  });

  it('goes back with its button too, asked for before it arrived', async () => {
    // Arrange
    await open('/northwind/shoppingcart/issues/14');
    await screen.findByRole('textbox', { name: 'Mensaje para ronin' });
    write('El total esta mal');
    fireEvent.keyDown(box(), { key: 'Enter' });

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    const before = withdrawn();
    answerSend(json({ conversation: 'c1', n: 1, editMs: 300 }, 201));

    // Assert
    await waitFor(() => expect(box().value).toBe('El total esta mal'));
    expect([before, withdrawn()]).toEqual([[], ['/api/chat/c1/messages/1/withdraw']]);
  });

  it('stays once its time passed, and Esc leaves the box as always', async () => {
    // Arrange
    await send('El total esta mal');
    box().focus();
    const offered = screen.queryByRole('button', { name: 'Editar' });

    // Act
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull());
    fireEvent.keyDown(box(), { key: 'Escape' });

    // Assert
    expect(offered).not.toBeNull();
    expect(withdrawn()).toEqual([]);
    expect(document.activeElement).not.toBe(box());
  });

  it('stays, and says why, when ronin was faster', async () => {
    // Arrange
    await send('El total esta mal');
    withdrawal = () => json({ error: 'El mensaje ya se está leyendo: no se puede editar.' }, 409);

    // Act
    fireEvent.keyDown(box(), { key: 'Escape' });

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('El mensaje ya se está leyendo: no se puede editar.');
    expect(box().value).toBe('');
    expect(document.querySelector('.ctx .msg[data-n="1"]')).not.toBeNull();
  });
});
