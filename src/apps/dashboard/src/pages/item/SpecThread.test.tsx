// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { specKey } from '@apps/dashboard/src/lib/spec.js';
import { liveTextArrived } from '@apps/dashboard/src/lib/spec-live.js';
import { useRef } from 'react';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { ChatThread } from '@apps/dashboard/src/shell/context/ChatThread.js';
import { Item } from './Item.js';
import { SpecPins } from './components/SpecThread/Pins.js';
import type { SpecShown } from './SpecThread.js';
import { detail, itemRead, NOW } from './test-view.js';

// A spec's conversation (#772), in the issue's chat in the right column
// (#1086): the chat with ronin, its suggestions, and the box that writes to
// it. Invented data.

const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
const session = {
  id: 'sp1',
  repo: 'acme/tienda',
  issue: '41',
  issueNumber: 41,
  issueKey: 'acme/tienda#41',
  workId: null,
  item: 'acme/tienda#41',
  appName: 'tienda',
  requestedBy: 'ana-dev',
  status: 'open',
  outcome: null,
  branch: 'ronin/41/spec',
  baseSha: 'a41c9e2f0',
  specDir: 'docs/ronin/specs/2026-10-21-telefono-cliente',
  files: [],
  prNumber: null,
  agentMs: 40_000,
  error: null,
  stoppedBy: null,
  startedAt: iso(20),
  activeAt: iso(2),
  endedAt: null,
};
const message = (over: Record<string, unknown>) => ({
  author: 'ronin',
  text: '',
  attachments: [],
  status: 'done',
  steps: [],
  suggestions: [],
  questions: [],
  later: 0,
  said: '',
  changed: [],
  createdAt: iso(10),
  endedAt: iso(9),
  ...over,
});
const answered = [
  message({ n: 1, author: 'ana-dev', text: 'Empieza por la ficha', attachments: [{ name: 'ficha.png', type: 'image/png', size: 20_480 }] }),
  message({
    n: 2,
    text: 'Encontré la ficha en `web/src/Ficha.tsx`. ¿El teléfono se muestra también en la lista?',
    suggestions: [
      { text: 'Sí, en las dos', recommended: true },
      { text: 'Solo en la ficha', recommended: false },
    ],
    changed: [
      { file: 'spec.md', section: 'Criterios de aceptación' },
      { file: 'spec.md', section: 'Decisiones' },
      { file: 'design.md', section: 'Modelo de datos' },
      { file: 'design.md', section: 'API' },
    ],
  }),
];

// The issue's chat as GET /api/chat answers it: its own messages, none by default.
const chatView = (more: Partial<ChatView> = {}): ChatView =>
  ({
    id: null,
    kind: 'item',
    title: null,
    repo: 'acme/tienda',
    branch: null,
    canWrite: true,
    messages: [],
    actions: [],
    blocked: null,
    more: false,
    unread: false,
    session: { mode: 'ask', model: '', effort: '', context: null, working: null, waiting: null },
    options: {
      models: [],
      skills: [],
      context: { compact: false, clear: false },
      change: { allowed: false, reason: 'Este issue todavía no tiene rama.' },
      files: { max: 5, maxBytes: 10 * 1024 * 1024, types: ['.png', '.md'] },
    },
    ...more,
  }) as ChatView;
let chat = chatView();

let posted: Array<[string, FormData | unknown]> = [];
// What the server says of the session, over the one above.
let served: Record<string, unknown> = {};
// The text of spec.md, when a test reads it whole.
let specText: string | null = null;
// The messages the server reads again: the ones shown.
let servedMessages: unknown[] = answered;
beforeEach(() => {
  posted = [];
  served = {};
  specText = null;
  servedMessages = answered;
  chat = chatView();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (url.endsWith('/files/visit')) return json({ since: null, unviewed: [] });
      if (!init?.method || init.method === 'GET') {
        if (url.startsWith('/api/spec?')) return json({ session: { ...session, ...served }, messages: servedMessages });
        if (url.endsWith('/api/spec/sp1/files'))
          return json({
            base: 'a41c9e2f0',
            specDir: session.specDir,
            files: [
              {
                path: `${session.specDir}/spec.md`,
                status: 'added',
                additions: 2,
                deletions: 0,
                patch: '@@ -0,0 +1,2 @@\n+# Teléfono\n+R1',
                changedIn: 2,
                ...(specText ? { content: specText } : {}),
              },
              { path: `${session.specDir}/design.md`, status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+# Diseño', changedIn: 1 },
            ],
          });
        if (url.endsWith('/detail')) return json(detail());
        if (url.endsWith('/files/mine')) return json({ viewed: [], review: null });
        if (url.includes('/files/presentation')) return json({ headSha: 'b2', presentation: null, questions: [], reviewed: [] });
        if (url.includes('/files/content')) return json({ sha: 'b2', text: '# Teléfono\n\nEl teléfono se muestra en la ficha.' });
        if (url.endsWith('/files'))
          return json({
            pr: 212,
            author: 'ronin-bot',
            headSha: 'b2',
            files: [
              {
                path: `${session.specDir}/spec.md`,
                status: 'added',
                additions: 3,
                deletions: 0,
                patch: '@@ -0,0 +1,3 @@\n+# Teléfono\n+\n+El teléfono se muestra en la ficha.',
              },
            ],
            threads: [],
          });
        return json({});
      }
      posted.push([url, init.body instanceof FormData ? init.body : JSON.parse(String(init.body ?? 'null'))]);
      return json({ n: 3 });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

function show(
  messages = answered,
  over: Record<string, unknown> = {},
  doc = 'issue',
  prototypes: unknown[] = [],
  actions: unknown[] = [],
  asks: unknown[] = [],
) {
  servedMessages = messages;
  const shown = itemRead({
    doc,
    item: { spec: { id: 'sp1', working: false }, pr: undefined },
    detail: detail({ ref: { kind: 'issue', number: 41 }, pr: undefined, actions } as never),
  });

  const spec = { session: { ...session, ...over }, messages, prototypes, asks, earlier: 0 };

  return showPage(
    <>
      <Item id={shown.id} />
      <Column id={shown.id} spec={spec as unknown as SpecShown} chat={chat} />
    </>,
    {
      shell: testShell(),
      snap: shown.snap,
      data: [...shown.data, [specKey(shown.id), spec]],
    },
  );
}

// The issue's conversation, in the right column (#1086).
function Column({ id, spec, chat: view }: { id: string; spec: SpecShown; chat: ChatView }) {
  const scroller = useRef<HTMLDivElement>(null);

  return (
    <aside className="ctx">
      <SpecPins spec={spec} />
      <div className="ctx-scroll" ref={scroller}>
        <ChatThread item={id} view={view} shown scroller={scroller} spec={spec} />
      </div>
    </aside>
  );
}

describe("a spec's conversation in the issue's chat (#1086)", () => {
  it('shows ronin on the left and the team on the right, with what it changed and the attachments', () => {
    // Act
    const { container } = show();

    // Assert
    const msgs = [...container.querySelectorAll('.chat .msg')];
    expect(msgs.map((m) => m.classList.contains('mine'))).toEqual([true, false]);
    expect(container.querySelector('.chat-mark')?.textContent).toContain('ana-dev pidió un spec · aplicación tienda');
    expect(container.querySelector('.att-f')?.getAttribute('href')).toBe('/api/spec/sp1/attachments/1/0');
    expect([...container.querySelectorAll('.changed button')].map((b) => b.textContent)).toEqual(['Criterios de aceptación', 'Diseño']);
    expect(container.querySelector('.spec-mark .c')?.textContent).toBe('borrador');
    expect(container.querySelector('.doc .chat')).toBeNull();
  });

  it("sends a suggestion as the person's message", async () => {
    // Arrange
    show();

    // Act
    fireEvent.click(screen.getByRole('button', { name: /Sí, en las dos/ }));

    // Assert
    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/spec/sp1/messages']));
    expect((posted[0]![1] as FormData).get('text')).toBe('Sí, en las dos');
  });

  it('sends what is written with Ctrl Enter, with its files', async () => {
    // Arrange
    show();
    const box = screen.getByRole('textbox', { name: 'Mensaje para ronin sobre el spec' });
    const file = new File(['png'], 'lista.png', { type: 'image/png' });

    // Act
    fireEvent.change(document.querySelector('.chat-composer input[type=file]')!, { target: { files: [file] } });
    fireEvent.change(box, { target: { value: 'Y en la lista también' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    const form = posted[0]![1] as FormData;
    expect(form.get('text')).toBe('Y en la lista también');
    expect((form.get('files') as File).name).toBe('lista.png');
  });

  it('refuses a file it does not read before sending it', () => {
    // Arrange
    show();

    // Act
    fireEvent.change(document.querySelector('.chat-composer input[type=file]')!, { target: { files: [new File(['x'], 'app.exe')] } });

    // Assert
    expect(document.querySelector('.att-bad')?.textContent).toContain('«app.exe» no se puede adjuntar');
    expect(document.querySelector('.chat-composer .att')).toBeNull();
  });

  it('shows one line while ronin answers, with its step and not the ones done, and lets the person write and stop it (#931)', async () => {
    // Arrange
    const working = [
      ...answered,
      message({ n: 3, author: 'ana-dev', text: 'Y en la lista', status: 'taken' }),
      message({ n: 4, status: 'working', steps: ['Leyó web/src/Ficha.tsx', 'Leyó web/src/Lista.tsx'] }),
      message({ n: 5, author: 'luis-qa', text: 'Y el correo', status: 'told' }),
    ];
    const { container } = show(working);

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }));

    // Assert
    expect(container.querySelectorAll('.typing')).toHaveLength(1);
    expect(container.querySelector('.sw-now')?.textContent).toBe('Leyendo web/src/Lista.tsx…');
    expect(container.textContent).not.toContain('Leyó web/src/Ficha.tsx');
    expect(container.querySelector('.sw-time')?.textContent).toMatch(/\d+ (s|min)/);
    expect(container.textContent).toContain('le llega mientras responde');
    expect(screen.getByRole('textbox', { name: 'Mensaje para ronin sobre el spec' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('textbox', { name: 'Mensaje para ronin sobre el spec' }).getAttribute('placeholder')).toBe(
      'Escríbele a ronin: lo lee mientras responde',
    );
    expect(screen.queryByRole('button', { name: /Sí, en las dos/ })).toBeNull();
    expect(container.querySelector('.spec-mark .c')?.textContent).toBe('ronin responde');
    await waitFor(() => expect(posted.map(([url]) => url)).toContain('/api/spec/sp1/interrupt'));
  });

  it('shows the text of the answer as it comes, with the indicator under it until it ends (#931)', async () => {
    // Arrange
    const working = [...answered, message({ n: 3, status: 'working', steps: ['Leyó web/src/Lista.tsx'] })];
    const { container } = show(working);

    // Act
    act(() => {
      liveTextArrived({ session: 'sp1', n: 3, from: 0, add: 'La lista ya tiene una columna para el correo, ' });
      liveTextArrived({ session: 'sp1', n: 3, from: 46, add: 'así que el teléfono va al lado.' });
    });

    // Assert
    const answer = container.querySelector('.msg[data-n="3"]');
    expect(answer?.textContent).toContain('La lista ya tiene una columna para el correo, así que el teléfono va al lado.');
    expect(answer?.querySelector('.typing')).not.toBeNull();
  });

  it('shows each prototype after the answer that asked for it: one made on the app with its pairs (#801), one in HTML while it is written (#931); once written, pinned above the chat (#1141)', () => {
    // Arrange
    const prototype = (over: Record<string, unknown>) => ({
      n: 1,
      version: 0,
      fromN: null,
      instruction: 'La lista con el teléfono',
      requestedBy: 'ana-dev',
      status: 'done',
      message: 'El teléfono va en una columna nueva.',
      summary: 'Agrega la columna.',
      shots: [
        { kind: 'antes', url: 'https://github.com/acme/tienda/blob/abc123/specs/41/antes-1.png?raw=true', viewport: 'desktop' },
        { kind: 'despues', url: 'https://github.com/acme/tienda/blob/abc123/specs/41/despues-1.png?raw=true', note: 'La columna', viewport: 'desktop' },
      ],
      patchUrl: 'https://github.com/acme/tienda/blob/abc123/specs/41/cambio.patch',
      error: null,
      createdAt: iso(5),
      endedAt: iso(1),
      ...over,
    });
    const later = [...answered, message({ n: 3, author: 'ana-dev', text: 'Se ve bien', createdAt: iso(1) })];

    // Act
    const { container } = show(later, {}, 'issue', [
      prototype({}),
      prototype({ n: 2, status: 'running', shots: [], patchUrl: null, message: null, createdAt: iso(0) }),
      prototype({ n: 3, version: 2, status: 'running', shots: [], patchUrl: null, message: 'La lista con la columna Teléfono.', createdAt: iso(0) }),
    ]);

    // Assert
    const order = [...container.querySelectorAll('.chat .msg, .chat .spec-proto')].map(
      (e) => e.getAttribute('data-n') ?? `p${e.getAttribute('data-prototype')}`,
    );
    expect(order).toEqual(['1', '2', 'p1', '3', 'p2']);
    const done = container.querySelector('[data-prototype="1"]')!;
    expect(done.textContent).toContain('El teléfono va en una columna nueva.');
    expect(done.querySelectorAll('.pd-pair img')).toHaveLength(2);
    expect(done.querySelector('a.link')?.getAttribute('href')).toBe('/api/spec/sp1/prototypes/1/patch');
    expect(container.querySelector('[data-prototype="2"] .spec-working')).not.toBeNull();
    const page = container.querySelector('.ctx-pins [data-prototype="3"]')!;
    expect(page.querySelector('.who')?.textContent).toContain('La lista con la columna Teléfono.');
    expect(page.querySelector('iframe')).toBeNull();
    expect(page.textContent).toContain('ronin lo cambia');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(within(page as HTMLElement).getByRole('button', { name: 'Editar en vivo ↗' }));
    expect(opened).toHaveBeenCalledWith('/api/spec/sp1/prototypes/3/live', '_blank');
  });

  it('still opens a prototype once the spec was merged, to look at', () => {
    // Arrange
    const prototype = {
      n: 1,
      version: 2,
      fromN: null,
      instruction: 'La lista con el teléfono',
      requestedBy: 'ana-dev',
      status: 'done' as const,
      message: 'La lista con la columna Teléfono.',
      summary: null,
      shots: [],
      patchUrl: null,
      error: null,
      createdAt: iso(5),
      endedAt: iso(4),
    };
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);

    // Act
    show(answered, { status: 'closed', outcome: 'merged', endedAt: iso(2) }, 'issue', [prototype]);
    fireEvent.click(screen.getByRole('button', { name: 'Ver en vivo ↗' }));

    // Assert
    expect(screen.queryByRole('button', { name: 'Editar en vivo ↗' })).toBeNull();
    expect(opened).toHaveBeenCalledWith('/api/spec/sp1/prototypes/1/live', '_blank');
  });

  it('closes the box once stopped, and says who stopped it', () => {
    // Act
    const { container } = show(answered, { status: 'closed', outcome: 'stopped', stoppedBy: 'luis-qa', endedAt: iso(1) });

    // Assert
    expect(screen.queryByRole('textbox', { name: 'Mensaje para ronin sobre el spec' })).toBeNull();
    expect(container.querySelector('.spec-closed')?.textContent).toContain('luis-qa detuvo el spec');
  });

  it("keeps it once approved, among the issue's messages by when they were written, with the chat's box", () => {
    // Arrange
    chat = chatView({
      id: 'c1',
      messages: [
        { id: '1', n: 1, author: 'luis-qa', login: 'luis-qa', fromAgent: false, at: iso(30), text: '¿Hace falta un spec?', status: 'done', replyTo: null },
        {
          id: '2',
          n: 2,
          author: 'ana-dev',
          login: 'ana-dev',
          fromAgent: false,
          at: iso(1),
          text: '¿Cuándo empieza la slice 1?',
          status: 'done',
          replyTo: null,
        },
      ],
    });

    // Act
    const { container } = show(answered, { status: 'closed', outcome: 'merged', endedAt: iso(2) });

    // Assert
    const shown = [...container.querySelectorAll('.ctx .msg, .ctx .spec-mark, .ctx .spec-closed')].map((e) => e.textContent ?? '');
    const at = (text: string) => shown.findIndex((t) => t.includes(text));
    expect([at('¿Hace falta'), at('pidió un spec'), at('Empieza por'), at('Encontré la'), at('se aprobó'), at('¿Cuándo')]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(container.querySelector('.spec-closed')?.textContent).toContain('El spec se aprobó y se mergeó');
    expect(screen.queryByRole('textbox', { name: 'Mensaje para ronin sobre el spec' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Mensaje para ronin' })).toBeTruthy();
  });

  it("shows what was asked over a prototype and over a preview among the spec's messages, where each was asked", () => {
    // Arrange
    const said = (id: string, at: string, over: Record<string, unknown>) => ({
      id,
      n: 0,
      author: 'ana-dev',
      login: 'ana-dev',
      fromAgent: false,
      at,
      text: '',
      status: 'done',
      replyTo: null,
      ...over,
    });
    const ronin = { author: 'ronin', login: null, fromAgent: true };
    const asks = [
      said('ask-1', iso(7), { text: 'El total en azul', refs: [{ kind: 'prototype', n: 1, element: { label: '‹b› «Total»' } }] }),
      said('ask-1-answer', iso(7), { ...ronin, text: 'El total va en azul.', note: 'Prototipo 1 · v2' }),
    ];
    chat = chatView({
      id: 'c1',
      messages: [
        said('1', iso(5), { n: 1, text: 'El botón más grande', refs: [{ kind: 'preview', page: '/pedidos' }] }),
        said('2', iso(5), { ...ronin, n: 2, text: 'Ahora mide 44 px.', replyTo: 1 }),
      ] as ChatView['messages'],
    });
    const later = [...answered, message({ n: 3, author: 'luis-qa', text: 'Se ve bien', createdAt: iso(3) })];

    // Act
    const { container } = show(later, {}, 'issue', [], [], asks);

    // Assert
    expect([...container.querySelectorAll('.ctx .msg .bubble')].map((m) => m.textContent?.trim()).slice(2)).toEqual([
      'El total en azul',
      'El total va en azul.',
      'El botón más grande',
      'Ahora mide 44 px.',
      'Se ve bien',
    ]);
    expect([...container.querySelectorAll('.ctx .msg .ref')].map((r) => r.textContent)).toEqual(['Prototipo 1 · ‹b› «Total»', 'Preview · /pedidos']);
    expect(container.querySelector('[data-n="ask-1-answer"] .who')?.textContent).toBe('Prototipo 1 · v2');
  });

  it('shows the card ronin asked for in the spec after the answer that asked, with its buttons for who asked', () => {
    // Arrange
    const asked = {
      id: 'k1',
      action: 'approve-spec',
      status: 'pending',
      title: 'Aprobar el spec del pull request #42',
      button: 'Aprobar el spec',
      notes: ['ronin lo mergea y empieza sus partes.'],
      askedBy: 'luis-qa',
      canConfirm: true,
      at: iso(1),
      after: null,
      spec: { session: 'sp1', after: 2 },
    };
    const before = { ...asked, id: 'k0', status: 'done', outcome: 'Hecho.', canConfirm: false, spec: { session: 'sp0', after: 2 }, at: iso(40) };
    chat = chatView({ id: 'c1', actions: [before, asked] as never });

    // Act
    const { container } = show();

    // Assert
    const order = [...container.querySelectorAll('.ctx .msg, .ctx [data-card]')].map((e) => e.getAttribute('data-card') ?? e.textContent?.slice(0, 12));
    expect(order).toEqual(['k0', 'Empieza por ', 'Encontré la ', 'k1']);
    const k1 = container.querySelector('.ctx [data-card="k1"]')!;
    expect(k1.querySelector('.who b')?.textContent).toBe('Aprobar el spec del pull request #42');
    expect([...k1.querySelectorAll('.cv-acts button')].map((b) => [b.textContent, b.className])).toEqual([
      ['Cancelar', 'btn-s'],
      ['Aprobar el spec', 'btn-s primary'],
    ]);
  });
});

describe('the Spec tab (#1086)', () => {
  it('shows the draft by its sections, the ones still missing with what they wait for and the changed ones marked', async () => {
    // Arrange
    specText =
      '# Teléfono\n\n## Lo que se busca\nVer el teléfono del cliente en su ficha.\n\n## Alcance\nSolo la ficha.\n\n## Decisiones\n- En la ficha (ana-dev).';
    const changed = [answered[0]!, message({ ...answered[1]!, changed: [{ file: 'spec.md', section: 'Alcance' }] })];

    // Act
    const { container } = show(changed, {}, 'spec');

    // Assert
    await waitFor(() => expect(container.querySelectorAll('.spec-doc section')).toHaveLength(5));
    const sections = [...container.querySelectorAll('.spec-doc section')];
    expect(sections.map((s) => s.querySelector('h2')?.textContent)).toEqual([
      'Lo que se busca',
      'Alcancecambió',
      'Criterios de aceptación',
      'Preguntas abiertas',
      'Decisiones',
    ]);
    expect(sections[0]!.textContent).toContain('Ver el teléfono del cliente en su ficha.');
    expect(sections[2]!.querySelector('.tbd')?.textContent).toBe('Sin definir todavía: sale de la conversación.');
    expect(sections[1]!.classList.contains('chg')).toBe(true);
    expect(sections[1]!.id).toBe('spec-sec-alcance');
    expect(container.querySelector('.doctab')?.textContent).toContain('Spec');
  });

  it('goes from the section a message names to the draft', async () => {
    // Arrange
    specText = '## Lo que se busca\nA.\n\n## Alcance\nB.';
    const changed = [answered[0]!, message({ ...answered[1]!, changed: [{ file: 'spec.md', section: 'Alcance' }] })];
    const { container } = show(changed);

    // Act
    fireEvent.click(within(container.querySelector('.changed') as HTMLElement).getByRole('button', { name: 'Alcance' }));

    // Assert
    await waitFor(() => expect(container.querySelector('#spec-sec-alcance')?.classList.contains('flash')).toBe(true));
  });
});

describe("a spec's draft and its pull request", () => {
  it('shows the draft in Archivos, read only, with what the last answer changed marked', async () => {
    // Act
    const { container } = show(answered, { files: [{ path: 'a', status: 'added', additions: 1, deletions: 0, changedIn: 2 }] }, 'files');

    // Assert
    await waitFor(() => expect(container.querySelectorAll('.fcard')).toHaveLength(2));
    expect(container.querySelector('.lv-band')?.textContent).toContain('Borrador: lo que ronin escribió en su copia de trabajo, en la rama ronin/41/spec');
    expect([...container.querySelectorAll('.fcard.recent')].map((c) => c.getAttribute('data-file'))).toEqual([`${session.specDir}/spec.md`]);
    expect(container.querySelector('.doctab .c.drf')?.textContent).toBe('borrador');
  });

  it('asks for the pull request from the head of the issue, as the list offers it (#1086)', async () => {
    // Arrange
    const head = (id: string, label: string) => ({
      id,
      label,
      command: label.toLowerCase(),
      help: `Ayuda de ${id}.`,
      preview: '',
      opens: id,
      place: 'head',
      confirm: true,
    });
    const { container } = show(
      answered,
      { files: [{ path: 'a', status: 'added', additions: 1, deletions: 0, changedIn: 2 }] },
      'issue',
      [],
      [head('spec-pr', 'Abrir el pull request')],
    );
    // Together in .hbtns, so they drop below the title all at once when it has no room.
    const buttons = [...container.querySelectorAll('.head .hbtns [data-action]')].map((b) => [b.textContent, b.className]);

    // Act
    fireEvent.click(within(container.querySelector('.head') as HTMLElement).getByRole('button', { name: 'Abrir el pull request' }));
    fireEvent.click(document.getElementById('dlg-yes')!);

    // Assert
    expect(buttons).toEqual([['Abrir el pull request', 'btn-s primary']]);
    expect(container.querySelector('.chat-composer .btn-s')).toBeNull();
    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/spec/sp1/pr']));
  });

  it('says where what changes goes once the pull request is open, without the button', () => {
    // Act
    const { container } = show(answered, { prNumber: 212, prState: 'open', files: [{ path: 'a', status: 'added', additions: 1, deletions: 0, changedIn: 2 }] });

    // Assert
    expect(screen.queryByRole('button', { name: 'Abrir el pull request' })).toBeNull();
    expect(container.querySelector('.chat-composer .r > .m')?.textContent).toBe('Lo que cambie va al pull request #212 en un commit nuevo');
  });
});

describe("comments on a spec's draft (#772)", () => {
  it('ask from a line of Código, and go to ronin together as one message', async () => {
    // Arrange
    const { container } = show(answered, { files: [{ path: 'a', status: 'added', additions: 1, deletions: 0, changedIn: 2 }] }, 'files');
    await waitFor(() => expect(container.querySelectorAll('.fcard')).toHaveLength(2));
    fireEvent.click(container.querySelector('.fcard[data-file$="design.md"] .md-mode button:nth-child(2)')!);

    // Act
    fireEvent.click(container.querySelector('.fcard[data-file$="design.md"] td.n.fl')!);
    fireEvent.click(screen.getByRole('button', { name: 'Pregunta' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Pregunta' }), { target: { value: '¿Hace falta un diagrama?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar comentario' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar a ronin' }));

    // Assert
    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/spec/sp1/messages']));
    expect((posted[0]![1] as FormData).get('text')).toBe(
      'Comentarios en el borrador (1):\n\n**Pregunta** · `design.md` · línea 1\n> # Diseño\n\n¿Hace falta un diagrama?',
    );
  });

  it('asks from the formatted Markdown of its pull request while the conversation goes on', async () => {
    // Arrange
    served = { prNumber: 212, prState: 'open' };
    const shown = itemRead({
      doc: 'files',
      item: {
        spec: { id: 'sp1', working: false },
        pr: { number: 212, title: 'docs(spec): Teléfono', url: '', author: 'ronin-bot', isDraft: true, reviewDecision: '', checks: [] },
      },
      detail: detail({
        ref: { kind: 'issue', number: 41, pr: 212 },
        pr: { ...detail().pr!, number: 212, headRefName: 'ronin/41/spec', isDraft: true },
      } as never),
    });
    const { container } = showPage(<Item id={shown.id} />, {
      shell: testShell(),
      snap: shown.snap,
      data: [...shown.data, [specKey(shown.id), { session: { ...session, prNumber: 212, prState: 'open' }, messages: answered }]],
    });
    // A Markdown shows its diff first: «Vista» renders it.
    fireEvent.click(await screen.findByRole('button', { name: 'Vista' }));
    const p = await waitFor(() => {
      const el = container.querySelector('.fcard .md-file p');
      expect(el).not.toBeNull();
      return el!;
    });
    const range = document.createRange();
    range.selectNodeContents(p);
    // jsdom doesn't measure: where the menu goes doesn't matter here.
    range.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    // Act
    fireEvent.mouseUp(p);
    fireEvent.click(screen.getByRole('button', { name: 'Pregunta' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Pregunta' }), { target: { value: '¿Y en la lista?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar comentario' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar a ronin' }));

    // Assert
    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/spec/sp1/messages']));
    expect((posted[0]![1] as FormData).get('text')).toContain('¿Y en la lista?');
  });

  it("doesn't show the empty first message of a spec asked for without where to start", () => {
    // Arrange
    const empty = [message({ n: 1, author: 'ana-dev', text: '' }), ...answered.slice(1)];

    // Act
    const { container } = show(empty);

    // Assert
    expect([...container.querySelectorAll('.chat .msg')].map((m) => m.classList.contains('mine'))).toEqual([false]);
  });
});
