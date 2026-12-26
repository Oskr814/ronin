// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProtoChatView } from '@apps/api/live-page.js';
import { ProtoChat } from './ProtoChat.js';

// «Ajustar en vivo» a prototype (#931): the issue's conversation over it, and
// what's asked there. Invented data.

const API = '/api/spec/sp1/prototypes/1/live';
const AT = '2026-12-01T10:00:00Z';

const message = (id: string, over: Partial<ProtoChatView['messages'][number]>): ProtoChatView['messages'][number] => ({
  id,
  n: 0,
  author: 'ana-dev',
  login: 'ana-dev',
  fromAgent: false,
  at: AT,
  text: '',
  status: 'done',
  replyTo: null,
  ...over,
});

const protoView = (over: Partial<ProtoChatView> = {}): ProtoChatView => ({
  messages: [],
  actions: [],
  more: false,
  me: 'ana-dev',
  edits: true,
  closed: false,
  working: false,
  proto: { n: 1, issue: 'northwind/shoppingcart#14', version: 2 },
  ...over,
});

// The stream of the conversation, as the API writes it.
class FakeSource {
  static last: FakeSource;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSource.last = this;
  }
  close() {}
}

const arrives = (view: ProtoChatView) => act(() => FakeSource.last.onmessage?.({ data: JSON.stringify(view) }));
const fromLoader = (data: Record<string, unknown>) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { origin: location.origin, data: { ronin: true, ...data } }));
  });

// What the chat asks of the page around.
let toPage: string[];
let answer: () => Response;
const sent: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  toPage = [];
  sent.length = 0;
  answer = () => new Response('{}', { status: 200 });
  sessionStorage.setItem(`ronin-live-layout:${API}`, JSON.stringify({ open: true, left: false }));
  vi.stubGlobal('EventSource', FakeSource);
  vi.spyOn(window, 'postMessage').mockImplementation(((data: { type: string }) => void toPage.push(data.type)) as never);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) });

      return answer();
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("the chat over a spec's prototype", () => {
  it("shows the issue's conversation: what was said in the spec, and what was asked here with the version it left", () => {
    // Arrange
    const { container } = render(<ProtoChat api={API} shownVersion={2} />);

    // Act
    arrives(
      protoView({
        messages: [
          message('spec-1', { text: 'Muéstrame la lista', author: 'luis-qa', login: 'luis-qa' }),
          message('spec-2', { text: 'Pedí el prototipo.', author: 'ronin', login: null, fromAgent: true }),
          message('ask-7', { text: 'El total en azul', refs: [{ kind: 'prototype', n: 1, element: { label: '‹b› «Total»' } }] }),
          message('ask-7-answer', { text: 'El total va en azul.', author: 'ronin', login: null, fromAgent: true, note: 'Prototipo 1 · v2' }),
        ],
      }),
    );

    // Assert
    expect(FakeSource.last.url).toBe(`${API}/events`);
    expect([...container.querySelectorAll('.msg .bubble')].map((m) => m.textContent)).toEqual([
      'Muéstrame la lista',
      'Pedí el prototipo.',
      'El total en azul',
      'El total va en azul.',
    ]);
    expect(container.querySelector('.msg.mine .ref')?.textContent).toBe('Prototipo 1 · ‹b› «Total»');
    expect(container.querySelector('[data-n="ask-7-answer"] .who')?.textContent).toBe('Prototipo 1 · v2');
  });

  it('asks for a change with the element pointed at', async () => {
    // Arrange
    render(<ProtoChat api={API} shownVersion={2} />);
    arrives(protoView());
    fromLoader({ type: 'picked', pick: { label: '‹b› «Total»', selector: 'main > b' } });

    // Act
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'En azul' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(sent).toHaveLength(1));

    // Assert
    expect(sent[0]).toEqual({ url: `${API}/ask`, body: { text: 'En azul', pick: { label: '‹b› «Total»', selector: 'main > b' } } });
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
  });

  it("keeps what was written when it couldn't go, and says why", async () => {
    // Arrange
    answer = () => new Response(JSON.stringify({ error: 'Este spec ya terminó.' }), { status: 409 });
    render(<ProtoChat api={API} shownVersion={2} />);
    arrives(protoView());

    // Act
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'En azul' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await screen.findByText('Este spec ya terminó.');

    // Assert
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'En azul');
  });

  it('loads the page again with a newer version, and what was being written is still there', () => {
    // Arrange
    render(<ProtoChat api={API} shownVersion={2} />);
    arrives(protoView());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Y más grande' } });
    const before = toPage.includes('reload');

    // Act
    arrives(protoView({ proto: { n: 1, issue: 'northwind/shoppingcart#14', version: 3 } }));
    const after = toPage.includes('reload');
    cleanup();
    render(<ProtoChat api={API} shownVersion={3} />);
    arrives(protoView({ proto: { n: 1, issue: 'northwind/shoppingcart#14', version: 3 } }));

    // Assert
    expect([before, after]).toEqual([false, true]);
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'Y más grande');
  });

  it('only reads, without the box, for who cannot write or once the spec ended', () => {
    // Arrange
    render(<ProtoChat api={API} shownVersion={2} />);

    // Act
    arrives(protoView({ edits: false }));
    const reader = screen.getByText(/Pedir cambios al prototipo es de quien puede escribir/);
    arrives(protoView({ edits: false, closed: true }));

    // Assert
    expect(reader).toBeTruthy();
    expect(screen.getByText('Este spec ya terminó: el prototipo queda como está.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe("the chat over a request's prototype (#1467)", () => {
  const OF_REQUEST = '/api/portal/requests/12/prototypes/1/live';

  it('speaks of the request, never of a spec', () => {
    sessionStorage.setItem(`ronin-live-layout:${OF_REQUEST}`, JSON.stringify({ open: true, left: false }));
    const { container } = render(<ProtoChat api={OF_REQUEST} shownVersion={2} />);

    arrives(protoView({ closed: true, edits: false, proto: { n: 1, request: 12, version: 2 } }));

    expect(container.textContent).toContain('pedido P-12');
    expect(screen.getByRole('button', { name: 'Volver al pedido' })).toBeTruthy();
    expect(container.textContent).toContain('Este prototipo ya no se cambia');
    expect(container.textContent).not.toContain('spec');
  });
});
