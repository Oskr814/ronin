// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { forgetViews } from '@apps/dashboard/src/lib/view-state.js';
import { MyRequests } from './MyRequests.js';

// The pages of the role Pedidos (#1467). Invented data.
const at = '2026-12-20T15:00:00.000Z';
const app = (id: string, name: string) => ({ repo: 'northwind/shoppingcart', org: 'Northwind', app: id, name });
const message = (id: number, from: string, text: string, over = {}) => ({ id, from, text, at, images: [], ...over });
const request = (number: number, status: string, over = {}) => ({
  number,
  title: `Pedido ${number}`,
  repo: 'northwind/shoppingcart',
  app: 'backoffice',
  appName: 'Northwind · Backoffice',
  status,
  kind: null,
  talk: false,
  asker: null as string | null,
  following: false,
  followable: false,
  asksIfSame: false,
  worded: false,
  cancellable: true,
  prioritized: false,
  replyToTeam: false,
  adjustmentsLeft: 2,
  interview: { round: 1, rounds: 2, correctionsLeft: 2 },
  createdAt: at,
  updatedAt: at,
  history: [{ step: 'opened', at }],
  interruptible: false,
  doing: [] as string[],
  takeBack: null as { message: number; ms: number } | null,
  stopped: false,
  messages: [message(1, 'person', 'Un filtro')],
  ...over,
});
const QUESTIONS = [
  { id: 'a', kind: 'one', header: 'Estados', text: '¿Qué estados?', options: ['Pendientes', 'Vencidos'], other: true },
  { id: 'b', kind: 'text', header: 'Quién', text: '¿Quién lo ve?' },
];

let requests: Array<ReturnType<typeof request>>;
// What moves on elsewhere, so a send is refused.
let refuse: (() => void) | null = null;
let apps: ReturnType<typeof app>[];
const posts: Array<[string, unknown]> = [];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  forgetViews();
  posts.length = 0;
  refuse = null;
  apps = [app('backoffice', 'Backoffice'), app('webapp', 'Tienda en línea')];
  requests = [
    request(3, 'interviewing', {
      kind: 'big',
      messages: [message(1, 'person', 'Un filtro'), message(2, 'ronin', 'Unas preguntas.', { questions: QUESTIONS })],
    }),
    request(2, 'proposed', { kind: 'minor' }),
    request(1, 'done'),
  ];
  S.asker = { name: 'Laura' };
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname.replace('/api/portal', '');
      if (init?.method === 'POST') {
        posts.push([path, JSON.parse(String(init.body ?? '{}'))]);
        if (refuse) {
          refuse();

          return new Response(JSON.stringify({ error: 'Este pedido no espera una respuesta ahora.' }), { status: 400 });
        }
        if (path !== '/requests') return json(requests.find((r) => path.startsWith(`/requests/${r.number}/`)));

        const made = request(4, 'answered', { talk: true, messages: [message(1, 'person', 'x'), message(2, 'ronin', 'Eso ya existe.')] });
        requests.push(made);

        return json(made);
      }
      if (path === '/me')
        return json({
          name: 'Laura',
          email: 'persona@gmail.com',
          apps,
          today: { used: 0, limit: 5, priorityUsed: 0, priorityLimit: 1 },
          mails: { answer: true, updates: true, deployed: true },
          updates: 0,
          atOnce: 2,
        });
      if (path === '/requests') return json(requests.map((r) => ({ ...r, messages: r.messages.length })));

      return json(requests.find((r) => path === `/requests/${r.number}`));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  S.asker = null;
  Object.assign(S.chat, { view: 'side', over: false });
});

function open(path: string) {
  history.replaceState(null, '', path);

  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MyRequests />
    </QueryClientProvider>,
  );
}
const write = (text: string) => {
  const box = document.querySelector<HTMLTextAreaElement>('#chat-text')!;
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
};

describe('the requests of who has the role Pedidos', () => {
  it('lists what is still going, and the rest by its filter', async () => {
    open('/');
    const table = await screen.findByRole('table');

    expect(within(table).getByText('Pedido 3')).toBeTruthy();
    expect(within(table).queryByText('Pedido 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Cerrados/ }));

    expect(within(screen.getByRole('table')).getByText('Pedido 1')).toBeTruthy();
  });

  it('sends the questions by steps, and the one left without an answer goes to the team', async () => {
    open('/pedidos/3');

    fireEvent.click(await screen.findByRole('button', { name: /Vencidos/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Dejar sin responder' }));
    expect(screen.getByText('Lo que quede sin responder lo decide el equipo.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar la respuesta' }));

    await waitFor(() =>
      expect(posts).toEqual([
        [
          '/requests/3/interview',
          {
            answers: [
              { id: 'a', choices: [1] },
              { id: 'b', unsure: true },
            ],
            note: '',
            images: [],
          },
        ],
      ]),
    );
  });

  it('says how far it is once the team is at it, and it goes on until it is in the application', async () => {
    const at = '2026-12-23T15:00:00.000Z';
    requests = [
      request(1, 'done', { advance: { state: 'merged', parts: null, startedAt: at, reviewedAt: at } }),
      request(2, 'big', { advance: { state: 'working', parts: { done: 1, total: 3 }, startedAt: at, reviewedAt: null } }),
      request(3, 'done', { advance: { state: 'live', parts: null, startedAt: at, reviewedAt: at } }),
    ];
    open('/pedidos/2');

    await screen.findByText('Se está haciendo el cambio, en 3 partes');
    const busy = document.querySelector('.pd-steps .working')?.textContent;
    const chips = document.querySelectorAll('.pd-head .chip').length;
    const side = [...document.querySelectorAll('.side .item')].map((el) => [el.querySelector('.t')!.textContent, el.querySelector('.last')!.textContent]);

    expect(busy).toBe('5Desarrollo');
    expect(chips).toBe(0);
    expect(side).toEqual([
      ['Pedido 1', 'Por publicar'],
      ['Pedido 2', 'En desarrollo, 1 de 3'],
    ]);
  });

  it('approves the prototype, once confirmed', async () => {
    open('/pedidos/2');

    fireEvent.click((await screen.findAllByRole('button', { name: 'Aprobar' }))[0]!);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aprobar' }));

    await waitFor(() => expect(posts).toEqual([['/requests/2/decision', { decision: 'aprobar', text: '' }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks for the application when the text does not name it, and answers a question there', async () => {
    open('/');
    await screen.findByText('¿Qué necesitas cambiar?');

    write('¿Dónde veo los que no han pagado?');
    fireEvent.click(await screen.findByRole('button', { name: 'Tienda en línea' }));

    expect(await screen.findByText('Eso ya existe.')).toBeTruthy();
    expect(posts[0]).toEqual(['/requests', expect.objectContaining({ app: 'webapp', text: '¿Dónde veo los que no han pagado?' })]);
    expect(location.pathname).toBe('/');
  });

  it('takes the application from the text', async () => {
    open('/');
    await screen.findByText('¿Qué necesitas cambiar?');

    write('En el backoffice falta un filtro');

    await waitFor(() => expect(posts[0]).toEqual(['/requests', expect.objectContaining({ app: 'backoffice' })]));
  });

  it('ends the conversation with the prototype, which opens live while it is to be decided', async () => {
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    requests = [
      request(2, 'proposed', {
        kind: 'minor',
        prototype: { round: 1, version: 3, edits: true },
        messages: [
          message(1, 'person', 'Un filtro'),
          message(2, 'person', 'Más grande', { live: { on: '«Total»' } }),
          message(3, 'ronin', 'Quedó.', { live: { version: 3 } }),
        ],
      }),
    ];
    open('/pedidos/2');

    const button = await screen.findByRole('button', { name: 'Editar en vivo' });
    fireEvent.click(button);

    expect(opened).toHaveBeenCalledWith('/api/portal/requests/2/prototypes/1/live', '_blank');
    const last = [...document.querySelectorAll('.msg')].at(-1)!;
    expect(last.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/en el prototipo · «Total»/)).toBeTruthy();
  });

  const working = (over = {}) => request(5, 'thinking', { interruptible: true, ...over });
  const box = () => document.querySelector<HTMLTextAreaElement>('#chat-text')!;

  it('searches by number, title or application, and says when none matches', async () => {
    requests = [request(12, 'asking', { title: 'Exportación de facturas' }), request(3, 'asking'), request(1, 'done', { title: 'Factura vieja' })];
    open('/');
    const search = await screen.findByRole('searchbox', { name: 'Buscar un pedido' });

    fireEvent.change(search, { target: { value: 'exportacion backoffice' } });
    expect(screen.getAllByRole('row')).toHaveLength(2);
    fireEvent.change(search, { target: { value: 'P-3' } });
    expect(within(screen.getByRole('table')).getByText('Pedido 3')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'vieja' } });
    expect(screen.getByText(/Ninguno coincide aquí\. Hay 1 en/)).toBeTruthy();
    fireEvent.change(search, { target: { value: 'nada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Borrar la búsqueda' }));

    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('writes while it works, says what it is doing, and stops it with nothing written', async () => {
    requests = [working({ doing: ['Leyó la guía de diseño'] })];
    open('/pedidos/5');

    expect((await screen.findAllByText(/Ley(endo|ó) la guía de diseño/)).length).toBeGreaterThan(0);
    write('Y por fecha');
    await waitFor(() => expect(posts).toEqual([['/requests/5/messages', { text: 'Y por fecha', images: [] }]]));
    await waitFor(() => expect(box().value).toBe(''));
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }));

    await waitFor(() => expect(posts.at(-1)![0]).toBe('/requests/5/stop'));
  });

  it('takes back the message just sent with Esc, to the box it came from', async () => {
    requests = [working({ takeBack: { message: 1, ms: 3000 } })];
    open('/pedidos/5');
    await screen.findByText('Conversación');
    write('Un filtro');

    expect(await screen.findByRole('button', { name: 'Editar' })).toBeTruthy();
    fireEvent.keyDown(box(), { key: 'Escape' });

    await waitFor(() => expect(posts.at(-1)).toEqual(['/requests/5/withdraw', { message: 1 }]));
    await waitFor(() => expect(box().value).toBe('Un filtro'));
    fireEvent.change(box(), { target: { value: '' } });
  });

  it('keeps what is being written while they look at another page', async () => {
    open('/pedidos/3');
    await screen.findByText('Conversación');

    fireEvent.change(box(), { target: { value: 'A medias' } });
    fireEvent.click(screen.getByRole('button', { name: /^Novedades/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Pedido 3/ })[0]!);

    await waitFor(() => expect(box()?.value).toBe('A medias'));
    fireEvent.change(box(), { target: { value: '' } });
  });

  it('opens the chat over the page, and . hides and shows it', async () => {
    open('/pedidos/3');
    await screen.findByText('Conversación');
    const dot = () => fireEvent.keyDown(document.body, { key: '.' });

    fireEvent.click(screen.getByRole('button', { name: 'Pantalla completa' }));
    expect(S.chat.view).toBe('full');
    dot();
    expect(S.chat.view).toBe('hidden');
    dot();

    expect(S.chat.view).toBe('side');
  });

  it('shows the request as it is now when a message is refused, and keeps what was written', async () => {
    requests = [request(5, 'asking')];
    open('/pedidos/5');
    await screen.findByText('Conversación');
    refuse = () => void (requests = [working()]);

    write('El de pendientes');

    expect(await screen.findByRole('textbox', { name: 'Escribir' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/no espera una respuesta/)).toBeNull());
    expect(box().value).toBe('El de pendientes');
    fireEvent.change(box(), { target: { value: '' } });
  });

  const menu = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Tus pedidos' }));

    return within(screen.getByRole('menu'));
  };

  it('starts another request from the menu while one is read, which goes on', async () => {
    requests = [working()];
    open('/pedidos/5');
    await screen.findByText('Conversación');
    fireEvent.change(box(), { target: { value: 'Y por fecha' } });

    fireEvent.click((await menu()).getByRole('menuitem', { name: 'Nuevo pedido' }));

    expect(await screen.findByText('¿Qué necesitas cambiar?')).toBeTruthy();
    expect(box().value).toBe('');
    write('En la tienda en línea, un filtro');
    await waitFor(() => expect(posts.map(([path]) => path)).toEqual(['/requests']));
    fireEvent.click((await menu()).getByRole('menuitemradio', { name: /Pedido 5/ }));
    await waitFor(() => expect(box().value).toBe('Y por fecha'));
    fireEvent.change(box(), { target: { value: '' } });
  });

  it('says how each one stands in the menu, and marks the one on screen', async () => {
    open('/pedidos/3');
    await screen.findByText('Conversación');

    const items = (await menu()).getAllByRole('menuitemradio');

    expect(items.map((i) => [i.querySelector('b')?.textContent, i.querySelector('.d')?.textContent, i.getAttribute('aria-checked')])).toEqual([
      ['Pedido 3', 'Te toca responder', 'true'],
      ['Pedido 2', 'Te toca decidir', 'false'],
      ['Pedido 1', 'Listo', 'false'],
    ]);
  });

  it('at the most that can be worked at once, keeps what is written and does not send it', async () => {
    requests = [working(), request(6, 'minor'), request(3, 'asking')];
    open('/');

    expect(await screen.findByText(/Se está trabajando en 2 pedidos/)).toBeTruthy();
    write('Otro en la tienda en línea');

    expect(posts).toEqual([]);
    expect(box().value).toBe('Otro en la tienda en línea');
    fireEvent.change(box(), { target: { value: '' } });
  });
});

describe('the requests that already exist', () => {
  const found = [
    { number: 22, title: 'Filtro de facturas vencidas', by: 'Diego', status: 'proposed', createdAt: at },
    { number: 2, title: 'Pedido 2', by: null, status: 'proposed', createdAt: at },
  ];
  const talk = (over = {}) =>
    request(7, 'asking', {
      talk: true,
      asksIfSame: true,
      messages: [message(1, 'person', 'Un filtro'), message(2, 'ronin', 'Hay pedidos parecidos:', { similar: found })],
      ...over,
    });
  const theirs = (over = {}) => request(22, 'proposed', { asker: 'Diego', cancellable: false, followable: true, ...over });

  it('are listed with whose they are, and saying it is one of them is sent', async () => {
    requests = [talk(), request(2, 'proposed')];
    open('/pedidos/7');

    const link = await screen.findByRole('link', { name: 'Filtro de facturas vencidas' });
    expect(link.closest('li')!.textContent).toContain('P-22, de Diego · Por decidir');
    expect(screen.getByRole('link', { name: 'Pedido 2' }).closest('li')!.textContent).toContain('P-2, tuyo · Te toca decidir');
    expect(location.pathname).toBe('/pedidos');
    fireEvent.click(screen.getByRole('button', { name: 'Ya está pedido' }));

    await waitFor(() => expect(posts).toEqual([['/requests/7/similar', { same: true }]]));
  });

  it('open to read them, with nothing to do but hearing when it is there', async () => {
    requests = [talk(), theirs()];
    open('/pedidos/7');

    fireEvent.click(await screen.findByRole('link', { name: 'Filtro de facturas vencidas' }));

    expect(await screen.findByText('Este pedido es de Diego. Se puede leer, y solo Diego escribe en él.')).toBeTruthy();
    expect(location.pathname).toBe('/pedidos/22');
    expect(screen.queryByRole('button', { name: 'Aprobar' })).toBeNull();
    expect(document.querySelector('.msg.team')!.textContent).toContain('Diego');
    fireEvent.click(screen.getByRole('button', { name: 'Avisarme cuando esté' }));
    await waitFor(() => expect(posts).toEqual([['/requests/22/follow', { on: true }]]));
  });

  it('are not asked about when they only asked for them', async () => {
    requests = [talk({ status: 'answered', asksIfSame: false })];
    open('/pedidos/7');

    await screen.findByRole('link', { name: 'Pedido 2' });

    expect(screen.queryByRole('button', { name: 'No es ninguno' })).toBeNull();
    expect(screen.queryByText('¿Es alguno de estos?')).toBeNull();
  });

  it('leave what is only a conversation out of the list, and in the menu', async () => {
    requests = [talk({ title: 'Una pregunta' }), request(2, 'proposed')];
    const { container } = open('/');
    await screen.findByText('Pedido 2', { selector: '.tt' });

    fireEvent.click(await screen.findByRole('button', { name: 'Tus pedidos' }));

    expect(container.querySelector('table')!.textContent).not.toContain('Una pregunta');
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: /Una pregunta/ }));
    expect(await screen.findByText('¿Es alguno de estos?')).toBeTruthy();
    expect(location.pathname).toBe('/pedidos');
  });
});
