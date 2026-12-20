// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { specKey } from '@apps/dashboard/src/lib/spec.js';
import { useRef } from 'react';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { ChatThread } from '@apps/dashboard/src/shell/context/ChatThread.js';
import { Item } from './Item.js';
import type { SpecShown } from './SpecThread.js';
import { detail, itemRead, NOW } from './test-view.js';

// ronin's questions in the spec's conversation (#1219): inside its answer,
// one with its buttons, several as steps answered at once, and what it
// said between steps folded with them. Invented data.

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
let servedMessages: unknown[] = [];
beforeEach(() => {
  posted = [];
  served = {};
  specText = null;
  servedMessages = [];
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
  messages: unknown[],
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
      <div className="ctx-scroll" ref={scroller}>
        <ChatThread item={id} view={view} shown scroller={scroller} spec={spec} />
      </div>
    </aside>
  );
}

const PAGO = {
  header: 'Pago',
  text: '¿Dónde se sugiere el tramo de Pago?',
  why: 'El pago solo existe al final de la compra.',
  options: [
    { text: 'En el carrito', recommended: true },
    { text: 'Al terminar la compra', recommended: false },
  ],
};
const REPETIR = {
  header: 'Repetir',
  text: '¿El tour se puede volver a ver?',
  why: 'Si no, quien lo saltó no lo ve después.',
  options: [
    { text: 'Sí, desde Mi cuenta', recommended: true },
    { text: 'No', recommended: false },
  ],
};
const MEDIAS = { header: 'A medias', text: '¿Cuenta como visto si se cierra a la mitad?', why: '', options: [{ text: 'Sí', recommended: true }] };
// Each test's answer has its own number: what was picked in an answer stays while the dashboard is open.
let n = 0;
const asked = (questions: unknown[], over: Record<string, unknown> = {}) => [
  message({ n: (n += 2) - 1, author: 'ana-dev', text: 'Solo con el flag' }),
  message({ n, text: 'Listo: decisión 10.', said: 'Reviso el flag.', steps: ['Leyó spec.md'], questions, ...over }),
];
const sent = () => (posted[0]![1] as FormData).get('text');

describe("ronin's questions in the spec's conversation (#1219)", () => {
  it('closes the answer with its one question and its buttons, and folds what it said between steps with the steps', async () => {
    // Arrange
    const { container } = show(asked([PAGO]));

    // Act
    fireEvent.click(screen.getByRole('button', { name: /En el carrito/ }));

    // Assert
    const answer = container.querySelector('.msg.ai')!;
    expect(answer.querySelector('.bubble')?.textContent).not.toContain('Reviso el flag.');
    expect(answer.querySelector('.cv-steps li.said')?.textContent).toBe('Reviso el flag.');
    expect(answer.querySelector('.ask .lbl')?.textContent).toBe('Te toca responder');
    expect(answer.querySelector('.ask .q')?.textContent).toBe(PAGO.text);
    expect(answer.querySelector('.ask .ask-why')?.textContent).toBe(PAGO.why);
    await waitFor(() => expect(posted.map(([url]) => url)).toEqual(['/api/spec/sp1/messages']));
    expect(sent()).toBe('En el carrito');
  });

  it('shows several as steps, each with its word, going to the next one as each is answered', () => {
    // Arrange
    const { container } = show(asked([PAGO, REPETIR, MEDIAS]));

    // Act
    fireEvent.click(screen.getByRole('button', { name: /En el carrito/ }));
    fireEvent.keyDown(container.querySelector('.ask.qblock')!, { key: '1' });

    // Assert
    const steps = [...container.querySelectorAll('.qtabs [role="tab"]')];
    expect(steps.map((s) => s.textContent)).toEqual(['Pago', 'Repetir', 'A medias', 'Enviar']);
    expect(steps.map((s) => s.querySelector('.ck') !== null)).toEqual([true, true, false, false]);
    expect(steps[2]!.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.ask .q')?.textContent).toBe(MEDIAS.text);
    expect(container.querySelectorAll('.qtabs .ln.ok')).toHaveLength(2);
  });

  it('sends the answers together, a line per question with its word, and says which went unanswered', async () => {
    // Arrange
    const { container } = show(asked([PAGO, REPETIR, MEDIAS]));
    fireEvent.click(screen.getByRole('button', { name: /En el carrito/ }));
    fireEvent.change(screen.getByLabelText('Otra respuesta'), { target: { value: 'Solo la primera vez' } });
    fireEvent.keyDown(screen.getByLabelText('Otra respuesta'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('tab', { name: 'Enviar' }));

    // Act
    const rows = [...container.querySelectorAll('.qsum li')].map((li) => li.textContent);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar 2 respuestas' }));

    // Assert
    expect(rows).toEqual(['PagoEn el carrito', 'RepetirSolo la primera vez', 'A mediassin responder']);
    expect(container.querySelector('.qacts .tot')?.textContent).toContain('ronin lo vuelve a preguntar');
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(sent()).toBe('Pago: En el carrito\nRepetir: Solo la primera vez');
  });

  it('says how many are left for after these, and leaves an answered question as plain text', () => {
    // Arrange
    const later = asked([PAGO, REPETIR], { later: 1 });
    const answered = [...asked([PAGO]), message({ n: n + 1, author: 'ana-dev', text: 'En el carrito' })];

    // Act
    const open = show(later).container.querySelector('.ask .later')?.textContent;
    cleanup();
    const { container } = show(answered);

    // Assert
    expect(open).toBe('Una pregunta más para después de estas · Verla');
    expect(container.querySelector('.ask.done .q')?.textContent).toBe(PAGO.text);
    expect(container.querySelector('.ask .lbl')).toBeNull();
    expect(screen.queryByRole('button', { name: /En el carrito/ })).toBeNull();
  });

  it('puts over the box what waits for an answer, to go to it once it is out of sight', () => {
    // Act
    const { container } = show(asked([PAGO, REPETIR, MEDIAS]));
    fireEvent.click(container.querySelector('.ask-pill')!);

    // Assert
    expect(container.querySelector('.chat-composer .ask-pill')?.textContent).toBe('Te toca responder3 preguntas');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('still shows the suggestions of an answer without questions, as before', () => {
    // Act
    show([message({ n: 1, text: '¿Va en la lista?', suggestions: [{ text: 'Sí', recommended: true }] })]);

    // Assert
    expect(document.querySelector('.spec-chips .btn-s')?.textContent).toBe('Sí · recomendada');
  });
});
