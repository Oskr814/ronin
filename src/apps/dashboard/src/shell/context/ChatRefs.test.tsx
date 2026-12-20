// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatRef } from '@apps/dashboard/src/lib/chat/refs.js';

// What the page adds to the chat (#1080): chips in the box, sent with the
// message, and marked on the page. Invented data: one PR and its chat.
const ITEM = 'northwind/shoppingcart#51';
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
    { id: ITEM, repo: 'northwind/shoppingcart', number: 51, kind: 'pr', title: 'Arregla el cupón', status: 'waiting', github: 'open', runs: 0, listed: true },
  ],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};
const CHAT = {
  id: null,
  kind: 'item',
  title: null,
  repo: 'northwind/shoppingcart',
  branch: 'arregla-el-cupon',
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
    files: { max: 5, maxBytes: 10 * 1024 * 1024, types: ['.png'] },
  },
};
const COMMENT: ChatRef = {
  kind: 'comment',
  source: 'thread',
  id: 'review-comment:7',
  thread: 'thread:T1',
  author: 'luis-qa',
  path: 'src/cart.ts',
  line: 12,
  said: [{ author: 'luis-qa', body: 'Falta el test del cupón vencido.' }],
};
const LINES: ChatRef = { kind: 'code', path: 'src/cart.ts', from: 10, to: 14, sha: 'abc1234' };

let answerSend: (r: Response) => void;
const posts: FormData[] = [];
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  posts.length = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (init?.method === 'POST' && path === '/api/chat/messages') {
        posts.push(init.body as FormData);

        return new Promise<Response>((done) => (answerSend = done));
      }
      if (path === '/api/snapshot') return json(SNAP);
      if (path === '/api/chat') return json(CHAT);

      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  history.replaceState(null, '', '/northwind/shoppingcart/pull/51');
  const { Shell } = await import('../Shell.js');
  const { queryClient } = await import('../state.js');
  const refs = await import('@apps/dashboard/src/lib/chat/refs.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Mensaje para ronin' })).not.toBeNull());

  return refs;
}

const box = () => screen.getByRole('textbox', { name: 'Mensaje para ronin' }) as HTMLTextAreaElement;
const chips = () => [...document.querySelectorAll('.ctx-foot .ref')].map((c) => c.textContent);

describe('what the page adds to the chat (#1080)', () => {
  it('shows a chip for a comment and one for the lines, and takes one out with its ×', async () => {
    // Arrange
    const refs = await open();

    // Act
    act(() => {
      refs.addChatRef(ITEM, COMMENT);
      refs.addChatRef(ITEM, LINES);
      refs.addChatRef(ITEM, COMMENT);
    });

    // Assert
    expect(chips()).toEqual(['luis-qa · cart.ts:12×', 'cart.ts:10–14×']);
    expect(box().placeholder).toBe('Pregunta o pide algo sobre esto…');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar cart.ts:10–14' }));
    expect(chips()).toEqual(['luis-qa · cart.ts:12×']);
  });

  it('lights on the page what its chip is hovered', async () => {
    // Arrange
    const refs = await open();
    act(() => refs.addChatRef(ITEM, COMMENT));

    // Act
    fireEvent.mouseEnter(document.querySelector('.ctx-foot .ref')!);

    // Assert
    expect(refs.litRef()).toBe('c:review-comment:7');
    fireEvent.mouseLeave(document.querySelector('.ctx-foot .ref')!);
    expect(refs.litRef()).toBeNull();
  });

  it('sends them with the message, shows them over its bubble, and gives them back if it does not go', async () => {
    // Arrange
    const refs = await open();
    act(() => {
      refs.addChatRef(ITEM, COMMENT);
      refs.addChatRef(ITEM, LINES);
    });
    fireEvent.change(box(), { target: { value: '¿Aplica?' } });

    // Act
    fireEvent.keyDown(box(), { key: 'Enter' });

    // Assert
    expect(JSON.parse(String(posts[0]!.get('refs')))).toEqual([COMMENT, LINES]);
    expect(chips()).toEqual([]);
    const mine = (await screen.findByText('¿Aplica?')).closest('.msg')!;
    expect(within(mine as HTMLElement).getByText('luis-qa · cart.ts:12')).toBeTruthy();
    answerSend(json({ error: 'No se pudo' }, 500));
    await waitFor(() => expect(chips()).toEqual(['luis-qa · cart.ts:12×', 'cart.ts:10–14×']));
  });

  it('sends with Enter and leaves Shift+Enter for a new line', async () => {
    // Arrange
    await open();
    fireEvent.change(box(), { target: { value: '¿Aplica?' } });

    // Act
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    const afterShift = posts.length;
    fireEvent.keyDown(box(), { key: 'Enter' });

    // Assert
    expect(afterShift).toBe(0);
    expect(posts).toHaveLength(1);
  });

  it('takes what the page puts in its box below what is written, with its lines, without sending it (#959)', async () => {
    // Arrange
    await open();
    const { putInChat } = await import('@apps/dashboard/src/lib/chat/draft.js');
    fireEvent.change(box(), { target: { value: 'Una duda:' } });

    // Act
    act(() => putInChat(ITEM, '¿Por qué se valida aquí?', LINES));

    // Assert
    expect(box().value).toBe('Una duda:\n\n¿Por qué se valida aquí?');
    expect(chips()).toEqual(['cart.ts:10–14×']);
    expect(posts).toEqual([]);
  });
});

describe('a comment of the page, to the chat', () => {
  it('goes in with a click and out with another, and its label says who and where', async () => {
    // Arrange
    const refs = await import('@apps/dashboard/src/lib/chat/refs.js');
    const { AddToChat } = await import('./AddToChat.js');
    const general: ChatRef = { kind: 'comment', source: 'comment', id: '31', author: 'ana-qa', said: [{ author: 'ana-qa', body: 'Falta el changelog.' }] };
    const { rerender } = render(<AddToChat item={ITEM} chatRef={general} />);

    // Act
    fireEvent.click(screen.getByRole('button', { name: /A la conversación/ }));
    rerender(<AddToChat item={ITEM} chatRef={general} />);

    // Assert
    expect(refs.inChat(ITEM, 'c:31')).toBe(true);
    expect(screen.getByRole('button').textContent).toBe('En la conversación');
    expect(refs.refLabel(general)).toBe('ana-qa · comentario general');
    expect(refs.refLabel({ ...general, source: 'review' })).toBe('ana-qa · review');
    fireEvent.click(screen.getByRole('button'));
    expect(refs.inChat(ITEM, 'c:31')).toBe(false);
  });

  it('shows the chat over a wide page, as Métricas, and beside a narrow one', async () => {
    // Arrange
    const { revealChat, setWideShown } = await import('../state/chat.js');
    const { S } = await import('../state.js');
    S.chat.view = 'hidden';
    S.chat.over = false;

    // Act
    setWideShown(true);
    revealChat();
    const over = { view: S.chat.view, over: S.chat.over };
    S.chat.over = false;
    setWideShown(false);
    revealChat();

    // Assert
    expect(over).toEqual({ view: 'hidden', over: true });
    expect(S.chat.view).toBe('side');
  });

  it('names what a message from the preview points at, or its page (#1084)', async () => {
    // Arrange
    const refs = await import('@apps/dashboard/src/lib/chat/refs.js');
    const element: ChatRef = {
      kind: 'preview',
      page: '/pedidos',
      element: { label: '<button> «Guardar» · Form.tsx', component: 'Form', file: 'src/Form.tsx:12' },
    };

    // Act
    const labels = [refs.refLabel(element), refs.refLabel({ kind: 'preview', page: '/pedidos' })];

    // Assert
    expect(labels).toEqual(['<button> «Guardar» · Form.tsx', 'Preview · /pedidos']);
    expect(refs.refTitle(element)).toBe('En la preview, /pedidos\nForm · src/Form.tsx:12');
    expect(refs.chatMark(ITEM, '/pedidos')).toBe('|');
  });

  it('marks the lines of the new side that are in the chat, and lights the hovered ones', async () => {
    // Arrange
    const refs = await import('@apps/dashboard/src/lib/chat/refs.js');
    refs.setChatRefs(ITEM, [LINES, COMMENT]);

    // Act
    refs.lightRef('l:src/cart.ts:10-14');

    // Assert
    expect([refs.lineMark(ITEM, 'src/cart.ts', 9), refs.lineMark(ITEM, 'src/cart.ts', 12), refs.lineMark(ITEM, 'src/other.ts', 12)]).toEqual([
      '',
      ' inctx flash',
      '',
    ]);
    expect(refs.chatMark(ITEM, 'src/cart.ts')).toBe('l:src/cart.ts:10-14,c:review-comment:7|l:src/cart.ts:10-14');
  });
});
