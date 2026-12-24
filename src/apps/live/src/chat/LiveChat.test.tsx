// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatActionView, ChatMessageView, LiveChatView } from './api.js';
import { LiveChat } from './LiveChat.js';

// The chat of a live preview (#1084): the conversation of its issue and PR,
// read and written through the preview's process. Invented data.

const message = (over: Partial<ChatMessageView>): ChatMessageView => ({
  id: '1',
  n: 1,
  author: 'ana-dev',
  login: 'ana-dev',
  fromAgent: false,
  at: '2026-12-01T10:00:00Z',
  text: 'Agrega un pedido cancelado',
  status: 'done',
  replyTo: null,
  ...over,
});

const card = (over: Partial<ChatActionView>): ChatActionView => ({
  id: 'a1',
  action: 'preview-stop',
  status: 'pending',
  title: 'Bajar la preview',
  button: 'Bajar',
  notes: [],
  askedBy: 'ana-dev',
  canConfirm: true,
  at: '2026-12-01T10:00:05Z',
  after: 1,
  ...over,
});

function chatView(over: Partial<LiveChatView> = {}, live: Partial<LiveChatView['live']> = {}): LiveChatView {
  return {
    id: 'conv-1',
    kind: 'item',
    title: 'Pedidos cancelados',
    repo: 'northwind/shoppingcart',
    branch: 'pedidos-cancelados',
    canWrite: true,
    messages: [],
    actions: [],
    blocked: null,
    more: false,
    unread: false,
    session: { mode: 'change', model: '', effort: '', context: null, working: null, waiting: null },
    options: {} as LiveChatView['options'],
    live: {
      item: 'northwind/shoppingcart#51',
      me: 'ana-dev',
      owner: 'ana-dev',
      edits: true,
      held: null,
      unsent: { count: 0, by: null },
      cards: ['preview', 'preview-stop'],
      dashboard: 'https://tablero.example.com/northwind/shoppingcart/pull/51',
      ...live,
    },
    ...over,
  } as LiveChatView;
}

type Sent = { url: string; body: Record<string, unknown> };

function serve(view: LiveChatView) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return new Response('{"ok":true}', { status: 201 });
      }

      return new Response(JSON.stringify(view), { status: 200 });
    }),
  );

  return sent;
}

const fromLoader = (data: Record<string, unknown>) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { origin: location.origin, data: { ronin: true, ...data } }));
  });

beforeEach(() => {
  sessionStorage.setItem('ronin-live-layout:/__ronin/api', JSON.stringify({ open: true, left: false }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('the chat of a live preview', () => {
  it("draws the conversation's messages, what each points at in the preview, and ronin's answer with its steps", async () => {
    // Arrange
    const view = chatView({
      messages: [
        message({ refs: [{ kind: 'preview', page: '/pedidos', element: { label: '‹button› «Cancelar»' } }] }),
        message({ id: '2', n: 2, author: 'luis-qa', login: 'luis-qa', text: 'Y el filtro también', at: '2026-12-01T10:01:00Z' }),
        message({
          id: '3',
          n: 3,
          author: 'ronin',
          login: null,
          fromAgent: true,
          text: 'Listo: agregué el pedido.',
          steps: ['Leyó src/orders.ts', 'Editó src/seed.ts'],
          at: '2026-12-01T10:02:00Z',
        }),
      ],
    });
    serve(view);

    // Act
    const { container } = render(<LiveChat />);
    await screen.findByText('Listo: agregué el pedido.');

    // Assert
    expect(container.querySelector('.msg.mine .ref.preview')?.textContent).toBe('‹button› «Cancelar»');
    expect(container.querySelector('.msg.team .bubble')?.textContent).toBe('Y el filtro también');
    expect(screen.getByText('Cómo lo hizo')).toBeTruthy();
  });

  it("shows ronin's text while it answers, as far as it was kept, with what it's doing over it (#1121)", async () => {
    // Arrange
    const view = chatView({
      messages: [
        message({}),
        message({
          id: '2',
          n: 2,
          author: 'ronin',
          login: null,
          fromAgent: true,
          status: 'working',
          text: 'Estoy agregando el pedido',
          steps: ['Leyó src/orders.ts'],
          at: '2026-12-01T10:02:00Z',
        }),
      ],
    });
    serve(view);

    // Act
    const { container } = render(<LiveChat />);
    await screen.findByText('Estoy agregando el pedido');

    // Assert
    expect(container.querySelector('.msg.ai .cv-how summary')?.textContent).toContain('Leyendo src/orders.ts');
  });

  it("confirms the preview's own cards here, and sends the rest to the dashboard", async () => {
    // Arrange
    serve(
      chatView({
        messages: [message({})],
        actions: [card({}), card({ id: 'a2', action: 'approve', title: 'Aprobar el pull request #51', button: 'Aprobar', at: '2026-12-01T10:00:06Z' })],
      }),
    );

    // Act
    const { container } = render(<LiveChat />);
    await screen.findByText('Bajar la preview');

    // Assert
    const own = container.querySelector('[data-card="a1"]')!;
    const other = container.querySelector('[data-card="a2"]')!;
    expect(own.querySelector('.btn-s.primary')?.textContent).toBe('Bajar');
    expect(other.querySelector('button')).toBeNull();
    expect(other.querySelector('a.tot')?.getAttribute('href')).toBe('https://tablero.example.com/northwind/shoppingcart/pull/51');
  });

  it('only reads, without the box, for who cannot write in the repository', async () => {
    // Arrange
    serve(chatView({ canWrite: false, messages: [message({})] }, { edits: false }));

    // Act
    render(<LiveChat />);
    await screen.findByText('Agrega un pedido cancelado');

    // Assert
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/Escribir aquí es de quien puede escribir/)).toBeTruthy();
    expect(screen.getByText(/solo lectura/)).toBeTruthy();
  });

  it('sends in Cambiar with the page open and the element pointed at', async () => {
    // Arrange
    const sent = serve(chatView());
    render(<LiveChat />);
    const box = await screen.findByRole('textbox');
    await fromLoader({ type: 'page', page: '/pedidos?estado=cancelado' });
    await fromLoader({ type: 'picked', pick: { label: '‹tr› «Pedido 1042»', component: 'OrderRow', file: 'src/OrderRow.tsx' } });

    // Act
    fireEvent.change(box, { target: { value: 'Quita este pedido' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(sent).toHaveLength(1));

    // Assert
    expect(sent[0]!.url).toBe('/__ronin/api/chat/messages');
    expect(sent[0]!.body).toMatchObject({ text: 'Quita este pedido', mode: 'change' });
    expect(JSON.parse(String(sent[0]!.body.refs))).toEqual([
      { kind: 'preview', page: '/pedidos?estado=cancelado', element: { label: '‹tr› «Pedido 1042»', component: 'OrderRow', file: 'src/OrderRow.tsx' } },
    ]);
  });

  it('asks in Preguntar when someone else has changes not sent, and says so', async () => {
    // Arrange
    const sent = serve(chatView({}, { edits: false, held: 'luis-qa tiene cambios sin enviar en el pull request', unsent: { count: 2, by: 'luis-qa' } }));
    render(<LiveChat />);
    const box = await screen.findByRole('textbox');

    // Act
    fireEvent.change(box, { target: { value: '¿Por qué falla el filtro?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(sent).toHaveLength(1));

    // Assert
    expect(sent[0]!.body.mode).toBe('ask');
    expect(screen.getByText(/luis-qa tiene cambios sin enviar/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Modo' })).toBeNull();
    expect(screen.queryByText('2 cambios sin enviar')).toBeNull();
  });

  it("asks in Preguntar in someone else's preview, and says whose it is in one line", async () => {
    // Arrange
    const sent = serve(
      chatView(
        {},
        { me: 'luis-qa', owner: 'ana-dev', edits: false, held: 'ana-dev tiene cambios sin enviar en el pull request', unsent: { count: 1, by: 'ana-dev' } },
      ),
    );
    const { container } = render(<LiveChat />);
    const box = await screen.findByRole('textbox');

    // Act
    fireEvent.change(box, { target: { value: '¿Qué cambió en el filtro?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(sent).toHaveLength(1));

    // Assert
    expect(sent[0]!.body.mode).toBe('ask');
    expect([...container.querySelectorAll('.lc-note')].map((n) => n.textContent)).toEqual(['La preview es de ana-dev: aquí solo se responden preguntas.']);
    expect(screen.queryByRole('combobox', { name: 'Modo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Descartar' })).toBeNull();
  });

  it('sends the changes not sent, as Archivos does', async () => {
    // Arrange
    const sent = serve(chatView({}, { unsent: { count: 2, by: 'ana-dev' } }));
    render(<LiveChat />);
    await screen.findByText('2 cambios sin enviar');

    // Act
    fireEvent.click(screen.getAllByRole('button', { name: 'Enviar' }).find((b) => b.classList.contains('btn-s'))!);
    await waitFor(() => expect(sent).toHaveLength(1));

    // Assert
    expect(sent[0]!.url).toBe('/__ronin/api/changes/send');
  });

  it('takes to Archivos in the dashboard on the unsent ones, and on the commit of each change', async () => {
    // Arrange
    serve(
      chatView(
        {
          messages: [
            message({
              id: '3',
              n: 3,
              author: 'ronin',
              login: null,
              fromAgent: true,
              text: 'Listo.\n\nQuedó en el commit `bb8f6b5`, sin enviar: «Validar el límite».',
              at: '2026-12-01T10:02:00Z',
            }),
          ],
        },
        { unsent: { count: 1, by: 'ana-dev' } },
      ),
    );

    // Act
    render(<LiveChat />);
    const sha = await screen.findByRole('link', { name: 'bb8f6b5' });

    // Assert
    expect(screen.getByRole('link', { name: 'Ver ↗' }).getAttribute('href')).toBe(
      'https://tablero.example.com/northwind/shoppingcart/pull/51?tab=files&commit=unsent',
    );
    expect(sha.getAttribute('href')).toBe('https://tablero.example.com/northwind/shoppingcart/pull/51?tab=files&commit=bb8f6b5');
  });
});
