// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The chat with ronin in the right column (#1078), with invented data: a
// repo with one issue, and its conversation as GET /api/chat answers it.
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
const HISTORY = {
  conversations: [
    { id: 'c7', title: 'Ideas para el envío', activeAt: AT, unread: true, busy: true },
    { id: 'c8', title: null, activeAt: AT, unread: false, busy: false },
  ],
  more: false,
};
const MODELS = [
  { id: 'opus', label: 'Opus 9', efforts: ['low', 'high'] },
  { id: 'sonnet', label: 'Sonnet 9', efforts: ['low', 'medium'] },
  { id: 'opus-8', label: 'Opus 8', efforts: [], older: true },
];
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
// The issue's spec as GET /api/spec answers it: none by default.
let spec: unknown = {};
let answerSend: (r: Response) => void;
let cardAnswer: (path: string) => Response = () => json({ error: 'no' }, 500);
let retryAnswer: () => Response = () => json({ error: 'no' }, 500);
const posts: Array<{ path: string; body: BodyInit | null | undefined }> = [];
const patches: unknown[] = [];
const reads: string[] = [];
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  chat = chatView();
  spec = {};
  cardAnswer = () => json({ error: 'no' }, 500);
  posts.length = 0;
  patches.length = 0;
  reads.length = 0;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://x');
      const path = url.pathname;
      if (init?.method === 'PATCH') {
        const asked = JSON.parse(String(init.body)) as Record<string, unknown>;
        patches.push(asked);
        const { mode, model, effort } = asked;

        return json({
          conversation: 'c9',
          session: { ...chat.session, ...(mode ? { mode } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
        });
      }
      // Someone looks at an item: state/look.test.ts.
      if (path.endsWith('/look')) return json({ read: false });
      if (init?.method === 'POST') {
        posts.push({ path, body: init.body });
        if (path === '/api/chat/messages') return new Promise<Response>((done) => (answerSend = done));
        if (path.startsWith('/api/chat/actions/')) return cardAnswer(path);
        if (/\/messages\/\d+\/retry$/.test(path)) return retryAnswer();
        return json({ ok: true });
      }
      if (path === '/api/snapshot') return json(SNAP);
      if (path === '/api/follows') return json({ follows: [] });
      if (path === '/api/chat/history') return json(HISTORY);
      if (path === '/api/spec') return json(spec);
      if (path === '/api/chat') {
        reads.push(url.search);

        return json(chat);
      }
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
const shell = () => document.getElementById('shell')!;
const box = () => screen.queryByRole('textbox', { name: 'Mensaje' });

describe('the chat in the right column (#1078)', () => {
  it('starts empty with a title that says where it is, and the box', async () => {
    // Arrange
    await open('/');
    const home = await screen.findByRole('heading', { name: '¿En qué trabajamos?' });
    cleanup();
    vi.resetModules();

    // Act
    await open('/northwind/shoppingcart/issues/14');

    // Assert
    expect(home).toBeTruthy();
    expect(await screen.findByRole('heading', { name: '¿Qué hacemos con #14?' })).toBeTruthy();
    expect(box()?.getAttribute('placeholder')).toBe('Pregunta o pide un cambio');
  });

  it("puts the person's own on the right, someone else's on the left with their name, and ronin's as text", async () => {
    // Arrange
    chat = chatView({
      id: 'c1',
      unread: true,
      messages: [message(1, 'ana-dev', 'Revisa el envío'), message(2, 'luis-qa', 'Y el descuento'), message(3, null, 'Ya lo **reviso**')],
    });

    // Act
    await open('/northwind/shoppingcart/issues/14');
    await screen.findByText('Revisa el envío');

    // Assert
    const of = (n: string) => document.querySelector(`.ctx .msg[data-n="${n}"]`)!;
    expect([of('1').className, of('2').className, of('3').className]).toEqual(['msg mine', 'msg team', 'msg ai']);
    expect(of('2').querySelector('.who b')?.textContent).toBe('luis-qa');
    expect(of('3').querySelector('.md strong')?.textContent).toBe('reviso');
    await waitFor(() => expect(posts.map((p) => [p.path, p.body])).toContainEqual(['/api/chat/c1/read', JSON.stringify({ n: 3 })]));
  });

  it('marks as read the answer to a new conversation of the workspace once it ends in view, not while it is written', async () => {
    // Arrange
    await open('/');
    fireEvent.change((await waitFor(() => box()))!, { target: { value: '¿Qué falta?' } });
    fireEvent.keyDown(box()!, { key: 'Enter' });
    chat = chatView({
      id: 'c9',
      kind: 'workspace',
      messages: [message(1, 'ana-dev', '¿Qué falta?', { status: 'taken' }), message(2, null, '', { status: 'working' })],
      session: { ...chatView().session, working: 2 },
    });
    answerSend(json({ conversation: 'c9', n: 1 }, 201));
    await waitFor(() => expect(document.querySelector('.ctx .msg[data-n="2"]')).not.toBeNull());
    const marked = () => posts.filter((p) => p.path === '/api/chat/c9/read').map((p) => p.body);
    const whileWritten = marked();
    chat = chatView({ id: 'c9', kind: 'workspace', unread: true, messages: [message(1, 'ana-dev', '¿Qué falta?'), message(2, null, 'Falta el envío.')] });
    const { queryClient } = await import('../state.js');

    // Act
    await queryClient.invalidateQueries({ queryKey: ['chat', 'workspace'] });

    // Assert
    await screen.findByText('Falta el envío.');
    expect(whileWritten).toEqual([]);
    await waitFor(() => expect(marked()).toEqual([JSON.stringify({ n: 2 })]));
  });

  it('sends with Ctrl+Enter to the open item, with its id, and shows the message before the answer', async () => {
    // Arrange
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.change((await waitFor(() => box()))!, { target: { value: '¿Por qué falla el total?' } });

    // Act
    fireEvent.keyDown(box()!, { key: 'Enter' });

    // Assert
    expect(await screen.findByText('¿Por qué falla el total?')).toBeTruthy();
    const sent = posts.find((p) => p.path === '/api/chat/messages')!.body as FormData;
    expect([sent.get('item'), sent.get('text'), sent.get('mode'), sent.get('refs')]).toEqual([
      'northwind/shoppingcart#14',
      '¿Por qué falla el total?',
      'ask',
      '[]',
    ]);
    expect(String(sent.get('clientId'))).not.toBe('');
    expect(sent.get('pageUrl')).toBe('/northwind/shoppingcart/issues/14');
    answerSend(json({ conversation: 'c1', n: 1 }, 201));
  });

  it("shows the server's reason when the message doesn't go, and gives the text back", async () => {
    // Arrange
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.change((await waitFor(() => box()))!, { target: { value: 'Hola' } });

    // Act
    fireEvent.keyDown(box()!, { key: 'Enter' });
    answerSend(json({ error: 'No se puede escribir en este issue' }, 403));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('No se puede escribir en este issue');
    expect((box() as HTMLTextAreaElement).value).toBe('Hola');
  });

  it('stops the answer under way with the round button while the box is empty', async () => {
    // Arrange
    chat = chatView({
      id: 'c1',
      messages: [message(1, 'ana-dev', 'Revisa el envío'), message(2, null, '', { status: 'working' })],
      session: { ...chatView().session, working: 2, waiting: 'Espera su turno: ronin responde a otra persona' },
    });
    await open('/northwind/shoppingcart/issues/14');

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Detener' }));

    // Assert
    await waitFor(() => expect(posts.map((p) => p.path)).toContain('/api/chat/c1/stop'));
    expect(screen.getByText('Espera su turno: ronin responde a otra persona')).toBeTruthy();
  });

  it('has no box for who may not write there', async () => {
    // Arrange
    chat = chatView({ canWrite: false });

    // Act
    await open('/northwind/shoppingcart/issues/14');

    // Assert
    expect(await screen.findByText('No tienes permiso para escribir aquí.')).toBeTruthy();
    expect(box()).toBeNull();
  });

  it('hides and shows with ., with a dot on its button when there is something to read', async () => {
    // Arrange
    localStorage.setItem('ronin-chat', JSON.stringify({ view: 'hidden', width: 400 }));
    chat = chatView({ id: 'c1', unread: true, messages: [message(1, null, 'Listo')] });
    await open('/northwind/shoppingcart/issues/14');
    const hidden = shell().classList.contains('chat-hidden');
    const dot = await waitFor(() => document.querySelector('.chat-open .unr'));

    // Act
    fireEvent.keyDown(document, { key: '.' });
    const shown = !shell().classList.contains('chat-hidden') && !screen.queryByRole('button', { name: 'Mostrar el chat' });
    fireEvent.keyDown(document, { key: '.' });

    // Assert
    expect([hidden, Boolean(dot), shown]).toEqual([true, true, true]);
    expect(shell().classList.contains('chat-hidden')).toBe(true);
    expect(JSON.parse(localStorage.getItem('ronin-chat')!).view).toBe('hidden');
  });

  it('takes the center and the column in full screen, and comes back', async () => {
    // Arrange
    await open('/');

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Pantalla completa' }));
    const full = shell().classList.contains('chat-full');
    fireEvent.click(screen.getByRole('button', { name: 'Volver al costado' }));

    // Assert
    expect(full).toBe(true);
    expect(shell().classList.contains('chat-full')).toBe(false);
  });

  it('keeps its width between 300 and 640 px when its edge is dragged', async () => {
    // Arrange
    await open('/');
    const grip = await screen.findByRole('separator', { name: 'Ancho del chat' });
    const drag = (x: number) => {
      fireEvent.mouseDown(grip);
      fireEvent.mouseMove(document, { clientX: x });
      fireEvent.mouseUp(document);
      return JSON.parse(localStorage.getItem('ronin-chat')!).width as number;
    };

    // Act
    const wide = drag(0);
    const narrow = drag(window.innerWidth - 10);

    // Assert
    expect([wide, narrow]).toEqual([640, 300]);
    expect(shell().style.getPropertyValue('--chat-w')).toBe('300px');
  });

  it('chooses the model and its effort from the line under the box, older models apart', async () => {
    // Arrange
    chat = chatView({ session: { ...chatView().session, model: 'opus', effort: 'high' }, options: { ...chatView().options, models: MODELS } });
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.click(await screen.findByRole('button', { name: 'Modelo: Opus 9, esfuerzo high' }));
    const menu = screen.getByRole('menu', { name: 'Modelo y esfuerzo' });
    const sections = [...menu.querySelectorAll('h5')].map((h) => h.textContent);

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'low' }));
    await screen.findByRole('button', { name: 'Modelo: Opus 9, esfuerzo low' });
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Sonnet 9' }));

    // Assert
    expect(sections).toEqual(['Modelo', 'Anteriores', 'Esfuerzo']);
    await waitFor(() =>
      expect(patches).toEqual([
        { item: 'northwind/shoppingcart#14', effort: 'low' },
        { item: 'northwind/shoppingcart#14', model: 'sonnet' },
      ]),
    );
    expect(await screen.findByRole('button', { name: /^Modelo: Sonnet 9/ })).toBeTruthy();
  });

  it("chooses the conversation's agent connection, and offers another when it can't be used (#1302)", async () => {
    // Arrange
    const agents = [
      { id: '7', name: 'Claude · acme', agent: 'claude', how: 'subscription', default: true, why: 'Sin cuota hasta las 15:30 UTC', keeps: true },
      { id: '12', name: 'Claude · gateway del equipo', agent: 'claude', how: 'gateway', default: false, why: null, keeps: true },
      { id: '9', name: 'Codex · equipo', agent: 'codex', how: 'account', default: false, why: 'Sin sesión', keeps: false },
    ];
    chat = chatView({
      session: { ...chatView().session, agent: '7', model: 'opus', effort: 'high' },
      options: { ...chatView().options, models: MODELS, agents },
    });
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.click(await screen.findByRole('button', { name: 'Agente: Claude · acme, Modelo: Opus 9, esfuerzo high' }));
    const menu = screen.getByRole('menu', { name: 'Agente, modelo y esfuerzo' });
    const items = [...menu.querySelectorAll<HTMLButtonElement>('.conn')].map((b) => [b.textContent, b.disabled]);

    // Act
    fireEvent.click(screen.getByRole('menuitemradio', { name: /gateway del equipo/ }));
    fireEvent.click(screen.getByText('Seguir con Claude · gateway del equipo'));

    // Assert
    expect(items).toEqual([
      ['Claude · acmeSin cuota hasta las 15:30 UTC', false],
      ['Claude · gateway del equipoGateway', false],
      ['Codex · equipoSin sesión', true],
    ]);
    expect(document.querySelector('[data-agentout]')!.textContent).toContain('Sin cuota hasta las 15:30 UTC. Esta conversación espera.');
    await waitFor(() =>
      expect(patches).toEqual([
        { item: 'northwind/shoppingcart#14', agent: '12' },
        { item: 'northwind/shoppingcart#14', agent: '12' },
      ]),
    );
  });

  it('asks before moving to a connection that gets what was said, with about what it costs (#1302)', async () => {
    // Arrange
    const agents = [
      { id: '7', name: 'Claude · acme', agent: 'claude', how: 'subscription', default: true, why: null, keeps: true },
      { id: '9', name: 'Codex · equipo', agent: 'codex', how: 'account', default: false, why: null, keeps: false },
    ];
    chat = chatView({
      id: 'c1',
      session: { ...chatView().session, agent: '7', model: 'opus', effort: 'high', handover: 38_200 },
      options: { ...chatView().options, models: MODELS, agents },
    });
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.click(await screen.findByRole('button', { name: /^Agente: Claude · acme/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Codex · equipo/ }));
    const card = document.querySelector('[data-switchcard]')!;
    const said = card.textContent;
    const before = [...patches];

    // Act
    const covered = screen.queryByRole('menu');
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }));

    // Assert
    expect(covered).toBeNull();
    expect(said).toContain('Codex · equipo no puede seguir la sesión de Claude · acme: recibe lo que se dijo en esta conversación y empieza sin caché.');
    expect(said).toContain('Unos 38 mil tokens.');
    expect(before).toEqual([]);
    await waitFor(() => expect(patches).toEqual([{ item: 'northwind/shoppingcart#14', agent: '9' }]));
    expect(document.querySelector('[data-switchcard]')).toBeNull();
    expect(await screen.findByRole('menu', { name: 'Agente, modelo y esfuerzo' })).toBeTruthy();
  });

  it('keeps the menu open on the models of the agent just chosen, until one is picked (#1354)', async () => {
    // Arrange
    const agents = [
      { id: '7', name: 'Claude · acme', agent: 'claude', how: 'subscription', default: true, why: null, keeps: true },
      { id: '12', name: 'Claude · gateway', agent: 'claude', how: 'gateway', default: false, why: null, keeps: true },
    ];
    const on = (agent: string, model: string, models: unknown[]) =>
      chatView({
        session: { ...chatView().session, agent, model, effort: 'high' },
        options: { ...chatView().options, models, agents },
      });
    const model = (id: string) => ({ id, label: id, efforts: [] });
    chat = on('7', 'opus', MODELS);
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.click(await screen.findByRole('button', { name: /^Agente: Claude · acme/ }));
    chat = on('12', 'team-large', [model('team-large'), model('team-small')]);

    // Act
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Claude · gateway/ }));
    const meanwhile = [screen.queryByRole('status')?.textContent, screen.queryByRole('menuitemradio', { name: 'Sonnet 9' })];
    const other = await screen.findByRole('menuitemradio', { name: 'team-small' });
    const chosen = screen.getByRole('menuitemradio', { name: /Claude · gateway/ }).getAttribute('aria-checked');
    fireEvent.click(other);

    // Assert
    expect(meanwhile).toEqual(['Leyendo sus modelos…', null]);
    expect(chosen).toBe('true');
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() =>
      expect(patches).toEqual([
        { item: 'northwind/shoppingcart#14', agent: '12' },
        { item: 'northwind/shoppingcart#14', model: 'team-small' },
      ]),
    );
  });

  it('offers Cambiar only when it can, says why not, and goes back to Preguntar with its ×', async () => {
    // Arrange
    chat = chatView({ options: { ...chatView().options, change: { allowed: false, reason: 'Este issue todavía no tiene rama.' } } });
    await open('/northwind/shoppingcart/issues/14');
    fireEvent.click(await screen.findByRole('button', { name: 'Modo: Preguntar' }));
    const change = screen.getByRole('menuitemradio', { name: /Cambiar/ }) as HTMLButtonElement;
    const said = change.textContent;
    fireEvent.keyDown(document, { key: 'Escape' });
    const closed = screen.queryByRole('menu') === null;
    cleanup();
    vi.resetModules();
    chat = chatView({ session: { ...chatView().session, mode: 'change' } });
    await open('/northwind/shoppingcart/issues/14');

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Volver a Preguntar' }));

    // Assert
    expect([change.disabled, said, closed]).toEqual([true, 'CambiarEste issue todavía no tiene rama.', true]);
    await waitFor(() => expect(patches).toEqual([{ item: 'northwind/shoppingcart#14', mode: 'ask' }]));
  });

  it("shows how full the session's context is only when the agent says it, in text from 75 %", async () => {
    // Arrange
    await open('/northwind/shoppingcart/issues/14');
    await waitFor(() => box());
    const without = document.querySelector('.ctxring');
    cleanup();
    vi.resetModules();
    chat = chatView({ session: { ...chatView().session, context: { used: 160_000, window: 200_000 } } });
    await open('/northwind/shoppingcart/issues/14');
    const ring = await screen.findByRole('button', { name: 'Contexto: 80 %' });

    // Act
    fireEvent.click(ring);

    // Assert
    expect(without).toBeNull();
    expect(ring.textContent).toBe('80 %');
    expect(screen.getByRole('dialog', { name: 'Contexto' }).textContent).toContain('80 % · 160k de 200k tokens');
  });

  it("lists the person's conversations in the workspace, opens one and writes in it", async () => {
    // Arrange
    await open('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Conversaciones' }));
    const items = await screen.findAllByRole('menuitemradio');
    const shown = items.map((b) => [
      b.querySelector('b')?.textContent,
      Boolean(b.querySelector('.unr')),
      b.querySelector('.d')?.textContent === 'Respondiendo',
    ]);

    // Act
    fireEvent.click(items[0]!);
    await waitFor(() => expect(reads).toContain('?conversation=c7'));
    fireEvent.change((await waitFor(() => box()))!, { target: { value: 'Sigamos' } });
    fireEvent.keyDown(box()!, { key: 'Enter' });

    // Assert
    expect(shown).toEqual([
      ['Ideas para el envío', true, true],
      ['Sin título', false, false],
    ]);
    const sent = await waitFor(() => posts.find((p) => p.path === '/api/chat/messages')!.body as FormData);
    expect([sent.get('conversation'), sent.get('item')]).toEqual(['c7', null]);
    answerSend(json({ conversation: 'c7', n: 1 }, 201));
  });

  it('starts another conversation from the same menu, once this one has something', async () => {
    // Arrange
    const add = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Conversaciones' }));

      return (await screen.findByRole('menuitem', { name: 'Nueva conversación' })) as HTMLButtonElement;
    };
    await open('/');
    const empty = (await add()).disabled;
    chat = chatView({ id: 'c7', kind: 'workspace', messages: [message(1, 'ana-dev', 'Hola')] });
    fireEvent.click((await screen.findAllByRole('menuitemradio'))[0]!);
    await waitFor(() => expect(document.querySelector('.ctx .msg')).not.toBeNull());
    chat = chatView({ kind: 'workspace', messages: [] });

    // Act
    fireEvent.click(await add());

    // Assert
    expect(empty).toBe(true);
    await waitFor(() => expect(document.querySelector('.ctx .msg')).toBeNull());
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

// ronin's cards (#1081), as GET /api/chat gives them with the messages.
const card = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  action: 'close-pr',
  status: 'pending',
  title: 'Cerrar el pull request #27',
  button: 'Cerrar',
  text: { label: 'Motivo', value: 'Se resuelve con otro enfoque' },
  notes: ['Se cierra sin mergear.', 'El issue #14 sigue abierto.'],
  askedBy: 'ana-dev',
  canConfirm: true,
  at: AT,
  after: 1,
  ...more,
});
const withCards = (...actions: object[]) =>
  chatView({
    id: 'c1',
    messages: [message(1, 'ana-dev', 'Ciérralo'), message(2, null, 'Quedó una tarjeta para que lo confirmes.', { replyTo: 1 })],
    actions,
  });
const cardOf = (id: string) => document.querySelector<HTMLElement>(`.ctx [data-card="${id}"]`);
const shownCard = async (id: string) => {
  await open('/northwind/shoppingcart/issues/14');

  return waitFor(() => cardOf(id)!);
};

describe("ronin's cards in the chat (#1081)", () => {
  it('set apart whom a text mentions, and still say once done whom it does not reach (#1198)', async () => {
    // Arrange
    chat = withCards(
      card('a1', {
        action: 'comment',
        status: 'done',
        outcome: 'Hecho',
        text: { label: 'Comentario', value: '@ana-qa, escribe a persona@gmail.com o mira `@otra`' },
        warnings: ['@ana-qa no tiene acceso a northwind/shoppingcart: la mención no le llega.'],
      }),
    );

    // Act
    const shown = await shownCard('a1');

    // Assert
    expect([...shown.querySelectorAll('.at')].map((m) => m.textContent)).toEqual(['@ana-qa']);
    expect(shown.querySelector('.cv-warn')?.textContent).toContain('la mención no le llega');
  });

  it('shows the card ronin asked for in the spec as soon as the stream says so, without reloading (#1086)', async () => {
    // Arrange
    const sources: Array<{ url: string; on: Record<string, (e: { data: string }) => void> }> = [];
    vi.stubGlobal(
      'EventSource',
      class {
        on: Record<string, (e: { data: string }) => void> = {};
        onerror: (() => void) | null = null;
        constructor(public url: string) {
          sources.push(this);
        }
        addEventListener(type: string, fn: (e: { data: string }) => void) {
          this.on[type] = fn;
        }
        close() {}
      },
    );
    const said = (n: number, author: string, text: string) => ({
      n,
      author,
      text,
      attachments: [],
      status: 'done',
      steps: [],
      suggestions: [],
      questions: [],
      later: 0,
      said: '',
      changed: [],
      createdAt: AT,
      endedAt: AT,
    });
    spec = {
      session: {
        id: 'sp1',
        repo: 'northwind/shoppingcart',
        issue: '14',
        issueKey: 'northwind/shoppingcart#14',
        item: 'northwind/shoppingcart#14',
        requestedBy: 'ana-dev',
        status: 'open',
        specDir: 'docs/specs/x',
        files: [],
        prNumber: null,
        prState: null,
        startedAt: AT,
        activeAt: AT,
        endedAt: null,
      },
      messages: [said(1, 'ana-dev', 'Está bien así: apruébalo'), said(2, 'ronin', 'Dejé la tarjeta para aprobarlo.')],
      prototypes: [],
      earlier: 0,
    };
    // The issue had no conversation of the chat yet: the spec's first card opens it.
    await open('/northwind/shoppingcart/issues/14');
    await screen.findByText('Dejé la tarjeta para aprobarlo.');
    const live = sources.find((s) => s.url === '/api/events')!;
    chat = chatView({
      id: 'c5',
      actions: [
        card('k1', {
          action: 'approve-spec',
          title: 'Aprobar el spec del pull request #27',
          button: 'Aprobar el spec',
          text: undefined,
          notes: [],
          after: null,
          spec: { session: 'sp1', after: 2 },
        }),
      ],
    });

    // Act
    act(() =>
      live.on['chat-action']({
        data: JSON.stringify({ type: 'chat-action', conversation: 'c5', items: ['northwind/shoppingcart#14'], id: 'k1', status: 'pending' }),
      }),
    );

    // Assert
    const k1 = await waitFor(() => {
      expect(cardOf('k1')).not.toBeNull();

      return cardOf('k1')!;
    });
    expect(k1.previousElementSibling?.textContent).toContain('Dejé la tarjeta para aprobarlo.');
    expect([...k1.querySelectorAll('.cv-acts button')].map((b) => b.textContent)).toEqual(['Aprobar el spec', 'Cancelar']);
  });

  it("shows a pending card after the answer, whole, with the page's button and Cancelar for who asked", async () => {
    // Arrange
    chat = withCards(card('k1'));

    // Act
    const k1 = await shownCard('k1');

    // Assert
    expect(k1.previousElementSibling?.getAttribute('data-n')).toBe('2');
    expect(k1.querySelector('.who b')?.textContent).toBe('Cerrar el pull request #27');
    expect(k1.querySelector('.cv-said')?.textContent).toContain('Se resuelve con otro enfoque');
    expect([...k1.querySelectorAll('.cv-notes li')].map((li) => li.textContent)).toEqual(['Se cierra sin mergear.', 'El issue #14 sigue abierto.']);
    expect([...k1.querySelectorAll('.cv-acts button')].map((b) => [b.textContent, b.className])).toEqual([
      ['Cerrar', 'btn-s primary'],
      ['Cancelar', 'btn-s'],
    ]);
  });

  it('shows no buttons to someone else, and how each card ended', async () => {
    // Arrange
    chat = withCards(
      card('k1', { askedBy: 'luis-qa', canConfirm: false }),
      card('k2', { status: 'done', outcome: 'Hecho.', canConfirm: false }),
      card('k3', { status: 'cancelled', outcome: 'Sin hacer.', canConfirm: false }),
      card('k4', { status: 'replaced', outcome: 'La reemplazó otra tarjeta.', canConfirm: false }),
      card('k5', { status: 'stale', outcome: 'Llegaron commits nuevos: no se hizo nada.', canConfirm: false }),
      card('k6', { status: 'failed', outcome: 'GitHub no respondió.', canConfirm: false }),
    );

    // Act
    await shownCard('k6');

    // Assert
    const foot = (id: string) => [cardOf(id)!.querySelector('.tot')?.textContent, [...cardOf(id)!.querySelectorAll('button')].map((b) => b.textContent)];
    expect(['k1', 'k2', 'k3', 'k4', 'k5', 'k6'].map(foot)).toEqual([
      ['Espera que luis-qa la confirme', []],
      ['Hecho.', []],
      ['Sin hacer.', []],
      ['La reemplazó otra tarjeta.', []],
      ['Llegaron commits nuevos: no se hizo nada.', []],
      ['GitHub no respondió.', ['Volver a intentar']],
    ]);
  });

  it('says an answer held for the changes goes when they are sent, with Cancelar only for who asked (#1080)', async () => {
    // Arrange
    const held = { action: 'reply-comment', status: 'held', title: 'Responder en el pull request #27', button: 'Publicar', canConfirm: false };
    chat = withCards(
      card('h1', { ...held, outcome: 'Sale cuando se envíen los cambios.' }),
      card('h2', { ...held, askedBy: 'luis-qa', outcome: 'Sale cuando se envíen los cambios.' }),
    );

    // Act
    await shownCard('h2');

    // Assert
    const foot = (id: string) => [cardOf(id)!.querySelector('.tot')?.textContent, [...cardOf(id)!.querySelectorAll('button')].map((b) => b.textContent)];
    expect(['h1', 'h2'].map(foot)).toEqual([
      ['Sale cuando se envíen los cambios.', ['Cancelar']],
      ['Sale cuando se envíen los cambios.', []],
    ]);
  });

  it('confirms through the route and draws the card as it came back', async () => {
    // Arrange
    chat = withCards(card('k1'));
    cardAnswer = () => json(card('k1', { status: 'done', outcome: 'Hecho.', canConfirm: false }));
    const k1 = await shownCard('k1');

    // Act
    fireEvent.click(within(k1).getByRole('button', { name: 'Cerrar' }));

    // Assert
    await waitFor(() => expect(cardOf('k1')!.dataset.status).toBe('done'));
    expect(posts.map((p) => p.path)).toContain('/api/chat/actions/k1/confirm');
    expect(cardOf('k1')!.querySelector('.tot')?.textContent).toBe('Hecho.');
  });

  it('gives the variables a card asks for to the preview, and confirms it without them (#1162)', async () => {
    // Arrange
    const asks = { action: 'preview-vars', title: 'Variables de entorno de la preview', button: 'Guardar', text: undefined, fields: ['API_TOKEN', 'OTHER'] };
    chat = withCards(card('k1', asks));
    cardAnswer = () => json(card('k1', { ...asks, status: 'done', outcome: 'Hecho.', canConfirm: false }));
    const k1 = await shownCard('k1');
    const save = within(k1).getByRole<HTMLButtonElement>('button', { name: 'Guardar' });
    const empty = save.disabled;

    // Act
    fireEvent.change(within(k1).getByLabelText('Valor de API_TOKEN'), { target: { value: 'valor-reconocible' } });
    fireEvent.click(save);

    // Assert
    await waitFor(() => expect(cardOf('k1')!.dataset.status).toBe('done'));
    expect(empty).toBe(true);
    expect(posts.map((p) => p.path.split('/').at(-1))).toEqual(['preview-vars', 'confirm']);
    expect(JSON.parse(String(posts[0]!.body))).toMatchObject({ set: [{ name: 'API_TOKEN', value: 'valor-reconocible' }], restart: true });
    expect(String(posts[1]!.body)).not.toContain('valor-reconocible');
    expect(cardOf('k1')!.querySelector('input')).toBeNull();
    expect(cardOf('k1')!.textContent).toContain('API_TOKEN, OTHER');
  });

  it('cancels through the route', async () => {
    // Arrange
    chat = withCards(card('k1'));
    cardAnswer = () => json(card('k1', { status: 'cancelled', outcome: 'Sin hacer.', canConfirm: false }));
    const k1 = await shownCard('k1');

    // Act
    fireEvent.click(within(k1).getByRole('button', { name: 'Cancelar' }));

    // Assert
    await waitFor(() => expect(cardOf('k1')!.dataset.status).toBe('cancelled'));
    expect(posts.map((p) => p.path)).toContain('/api/chat/actions/k1/cancel');
  });

  it('draws a 409 as the card came back, with why nothing was done', async () => {
    // Arrange
    const why = 'Llegaron commits nuevos desde que se pidió: no se hizo nada.';
    chat = withCards(card('k1', { action: 'approve', title: 'Aprobar el pull request #27', button: 'Aprobar', text: undefined }));
    cardAnswer = () => json({ ...card('k1', { status: 'stale', outcome: why, canConfirm: false }), error: why }, 409);
    const k1 = await shownCard('k1');

    // Act
    fireEvent.click(within(k1).getByRole('button', { name: 'Aprobar' }));

    // Assert
    await waitFor(() => expect(cardOf('k1')!.dataset.status).toBe('stale'));
    expect(within(cardOf('k1')!).getByRole('alert').textContent).toBe(why);
  });

  it('tries a failed one again, and draws the new card after it', async () => {
    // Arrange
    chat = withCards(card('k1', { status: 'failed', outcome: 'GitHub no respondió.', canConfirm: false }));
    cardAnswer = () => json(card('k2', { at: '2026-12-01T15:05:00Z' }));
    const k1 = await shownCard('k1');

    // Act
    fireEvent.click(within(k1).getByRole('button', { name: 'Volver a intentar' }));

    // Assert
    await waitFor(() => expect(cardOf('k2')).not.toBeNull());
    expect(posts.map((p) => p.path)).toContain('/api/chat/actions/k1/retry');
    expect(cardOf('k1')!.nextElementSibling).toBe(cardOf('k2'));
  });
});

// A blocked work (#1085), as GET /api/chat says it.
const BLOCK = { at: '2026-12-01T14:00:00Z', reason: 'Falta una respuesta.', cause: 'needs_info', excerpt: '¿El envío se cobra aparte?' };
const notice = () => document.querySelector<HTMLElement>('.ctx .msg.blocked');

describe('a blocked work in the chat (#1085)', () => {
  it('starts the conversation saying it in red, with why and what ronin needs, and the box asks for the answer', async () => {
    // Arrange
    chat = chatView({ blocked: BLOCK });

    // Act
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => notice()!);

    // Assert
    expect(shown.querySelector('.blk')?.textContent).toBe('Bloqueado');
    expect(shown.textContent).toContain('Falta una respuesta.');
    expect(shown.querySelector('blockquote')?.textContent).toBe('¿El envío se cobra aparte?');
    expect(shown.textContent).toContain('Si me respondes aquí, anoto tu respuesta y retomo.');
    expect(box()?.getAttribute('placeholder')).toBe('Responde la pregunta');
  });

  it('says it where it blocked among the messages, and what ronin can do by its cause', async () => {
    // Arrange
    chat = chatView({
      id: 'c1',
      blocked: { ...BLOCK, at: '2026-12-01T15:30:00Z', cause: 'empty_checklist', excerpt: null },
      messages: [message(1, 'ana-dev', 'Empieza'), message(2, null, 'Va.'), message(3, 'ana-dev', '¿Y ahora?', { at: '2026-12-01T16:00:00Z' })],
    });

    // Act
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => notice()!);

    // Assert
    expect(shown.previousElementSibling?.getAttribute('data-n')).toBe('2');
    expect(shown.nextElementSibling?.getAttribute('data-n')).toBe('3');
    expect(shown.querySelector('blockquote')).toBeNull();
    expect(shown.textContent).toContain('El plan quedó vacío. Puedo volver a intentarlo, o convertirlo en spec.');
    expect(box()?.getAttribute('placeholder')).toBe('Pregunta o pide un cambio');
  });

  it('shows the card to turn it into a spec, with where to start', async () => {
    // Arrange
    chat = chatView({
      ...withCards(
        card('k1', {
          action: 'spec',
          title: 'Convertir el issue #14 en spec',
          button: 'Convertir en spec',
          text: { label: 'Por dónde empezar', value: 'El envío por zonas' },
          notes: [],
        }),
      ),
      blocked: BLOCK,
    });

    // Act
    const k1 = await shownCard('k1');

    // Assert
    expect(notice()).not.toBeNull();
    expect(k1.querySelector('.who b')?.textContent).toBe('Convertir el issue #14 en spec');
    expect(k1.querySelector('.cv-said')?.textContent).toContain('El envío por zonas');
    expect([...k1.querySelectorAll('.cv-acts button')].map((b) => b.textContent)).toEqual(['Convertir en spec', 'Cancelar']);
  });

  it('says nothing once it is taken up again', async () => {
    // Arrange
    chat = withCards();

    // Act
    await open('/northwind/shoppingcart/issues/14');
    await screen.findByText('Ciérralo');

    // Assert
    expect(notice()).toBeNull();
  });
});

describe("issues that start in the workspace's chat (#1083)", () => {
  const created = (id: string, more: Record<string, unknown> = {}) =>
    card(id, {
      action: 'new-issue',
      title: 'Crear 3 issues',
      button: 'Crear',
      text: { label: 'Títulos y descripciones', value: '**1. Envío gratis**\n\nDesde cierto monto.' },
      notes: ['Se crean a tu nombre.'],
      ...more,
    });
  const inWorkspace = async (...actions: object[]) => {
    chat = chatView({
      id: 'c7',
      kind: 'workspace',
      messages: [message(1, 'ana-dev', 'Ábrelos'), message(2, null, 'Quedó la tarjeta.', { replyTo: 1 })],
      actions,
    });
    await open('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Conversaciones' }));
    fireEvent.click((await screen.findAllByRole('menuitemradio'))[0]!);
  };

  it('shows the card with every issue whole, and Crear for who asked', async () => {
    // Act
    await inWorkspace(created('k1'));
    const k1 = await waitFor(() => {
      expect(cardOf('k1')).not.toBeNull();

      return cardOf('k1')!;
    });

    // Assert
    expect(k1.querySelector('.who b')?.textContent).toBe('Crear 3 issues');
    expect(k1.querySelector('.cv-said')?.textContent).toContain('Envío gratis');
    expect([...k1.querySelectorAll('.cv-acts button')].map((b) => b.textContent)).toEqual(['Crear', 'Cancelar']);
  });

  it('leaves Seguir en #N → once done, which opens the issue', async () => {
    // Arrange
    await inWorkspace(
      created('k1', { status: 'done', outcome: 'Hecho.', canConfirm: false, links: [{ id: 'northwind/shoppingcart#14', label: 'Seguir en #14 →' }] }),
    );
    const next = await waitFor(() => {
      expect(cardOf('k1')?.querySelector('.cv-next')).toBeTruthy();

      return cardOf('k1')!.querySelector<HTMLAnchorElement>('.cv-next')!;
    });

    // Act
    fireEvent.click(next);

    // Assert
    expect([next.textContent, next.getAttribute('href')]).toEqual(['Seguir en #14 →', '/northwind/shoppingcart/issues/14']);
    await waitFor(() => expect(location.pathname).toBe('/northwind/shoppingcart/issues/14'));
  });

  it('names the issue it delegates by its title, linking to its page', async () => {
    // Arrange
    await inWorkspace(
      card('k1', {
        action: 'assign',
        title: 'Delegar el issue #12',
        button: 'Delegar',
        notes: ['Lo toma enseguida.'],
        item: { id: 'northwind/shoppingcart#12', title: 'El cupón no suma' },
      }),
    );
    const link = await waitFor(() => {
      expect(cardOf('k1')?.querySelector('.cv-item')).toBeTruthy();

      return cardOf('k1')!.querySelector<HTMLAnchorElement>('.cv-item')!;
    });

    // Act
    fireEvent.click(link);

    // Assert
    expect([link.textContent, link.getAttribute('href')]).toEqual(['El cupón no suma', '/northwind/shoppingcart/issues/12']);
    expect([...cardOf('k1')!.querySelectorAll('.cv-acts button')].map((b) => b.textContent)).toEqual(['Delegar', 'Cancelar']);
    await waitFor(() => expect(location.pathname).toBe('/northwind/shoppingcart/issues/12'));
  });

  it('keeps on a failed card what it made before failing, with Volver a intentar (#959)', async () => {
    // Arrange
    await inWorkspace(
      created('k1', {
        status: 'failed',
        outcome: 'No se pudo crear «Retiro en tienda»: GitHub no responde.',
        links: [{ id: 'northwind/shoppingcart#14', label: 'Seguir en #14 →' }],
      }),
    );

    // Act
    const k1 = await waitFor(() => {
      const shown = cardOf('k1');
      expect(shown?.querySelector('.cv-next')).toBeTruthy();

      return shown!;
    });

    // Assert
    expect(k1.querySelector('.cv-next')?.textContent).toBe('Seguir en #14 →');
    expect([...k1.querySelectorAll('button')].map((b) => b.textContent)).toContain('Volver a intentar');
  });
});

// A preview that didn't come up (#1082), as GET /api/chat says it.
const FAILURE = {
  command: 'p1',
  item: 'northwind/shoppingcart#15',
  why: 'pnpm install no pudo bajar un paquete',
  log: ['Progress: resolved 412', 'ERR_PNPM_FETCH_404 GET https://registry.example.com/paquete: Not Found - 404', 'exit 1'],
};
const failedMessage = (preview: Record<string, unknown> = {}) =>
  message(4, null, `La preview no levantó: ${FAILURE.why}`, { preview: { ...FAILURE, ...preview } });
const failedOne = () => document.querySelector<HTMLElement>('.ctx .msg[data-n="4"]');

describe('a preview that failed, in the chat (#1082)', () => {
  it('says it in red with why, the log folded with its lines, and Volver a intentar on its own, with no card', async () => {
    // Arrange
    chat = chatView({ id: 'c1', messages: [failedMessage()] });

    // Act
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => failedOne()!);

    // Assert
    expect(shown.querySelector('.blk')?.textContent).toBe('no levantó');
    expect(shown.textContent).toContain('pnpm install no pudo bajar un paquete');
    const log = shown.querySelector('details.pvlog')!;
    expect(log.hasAttribute('open')).toBe(false);
    expect(log.querySelector('summary')?.textContent).toBe('El log de la preview · 3 líneas');
    expect(log.querySelector('pre.logt')?.textContent).toContain('ERR_PNPM_FETCH_404');
    expect(within(shown).getByRole('button', { name: 'Volver a intentar' }).className).toBe('btn-s');
    expect(document.querySelector('.ctx .cv-card')).toBeNull();
  });

  it('asks for it again from the message, which then says Reintentada', async () => {
    // Arrange
    chat = chatView({ id: 'c1', messages: [failedMessage()] });
    retryAnswer = () => json({ preview: { ...FAILURE, retriedBy: 'ana-dev' } });
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => failedOne()!);

    // Act
    fireEvent.click(within(shown).getByRole('button', { name: 'Volver a intentar' }));

    // Assert
    await waitFor(() => expect(failedOne()!.querySelector('.pvacts')?.textContent).toBe('Reintentada'));
    expect(posts.map((p) => p.path)).toContain('/api/chat/c1/messages/4/retry');
  });

  it('asks under it for the variables the app lacks, and gives them to the preview before trying again (#1162)', async () => {
    // Arrange
    chat = chatView({ id: 'c1', messages: [failedMessage({ missing: ['API_TOKEN', 'OTHER'] })] });
    retryAnswer = () => json({ preview: { ...FAILURE, retriedBy: 'ana-dev' } });
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => failedOne()!);
    const field = within(shown).getByLabelText<HTMLInputElement>('Valor de API_TOKEN');

    // Act
    fireEvent.change(field, { target: { value: 'valor-reconocible' } });
    fireEvent.click(within(shown).getByRole('button', { name: 'Guardar y volver a intentar' }));

    // Assert
    await waitFor(() => expect(failedOne()!.querySelector('.pvacts')?.textContent).toBe('Reintentada'));
    expect(field.type).toBe('password');
    const vars = encodeURIComponent('northwind/shoppingcart#15');
    expect(posts.map((p) => p.path)).toEqual([`/api/items/${vars}/preview-vars`, '/api/chat/c1/messages/4/retry']);
    expect(JSON.parse(String(posts[0]!.body))).toEqual({ set: [{ name: 'API_TOKEN', value: 'valor-reconocible' }], remove: [], restart: false });
    expect(String(posts[1]!.body)).not.toContain('valor-reconocible');
  });

  it('says why when it was already tried again', async () => {
    // Arrange
    chat = chatView({ id: 'c1', messages: [failedMessage()] });
    retryAnswer = () => json({ error: 'Ya la volvió a intentar luis-qa.' }, 409);
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => failedOne()!);

    // Act
    fireEvent.click(within(shown).getByRole('button', { name: 'Volver a intentar' }));

    // Assert
    expect((await within(shown).findByRole('alert')).textContent).toBe('Ya la volvió a intentar luis-qa.');
  });

  it('keeps Reintentada in the history', async () => {
    // Arrange
    chat = chatView({ id: 'c1', messages: [failedMessage({ retriedBy: 'luis-qa' })] });

    // Act
    await open('/northwind/shoppingcart/issues/14');
    const shown = await waitFor(() => failedOne()!);

    // Assert
    expect(shown.querySelector('.pvacts')?.textContent).toBe('Reintentada');
    expect(within(shown).queryByRole('button', { name: 'Volver a intentar' })).toBeNull();
  });
});
