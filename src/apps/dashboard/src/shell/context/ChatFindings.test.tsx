// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FindingRef } from '@domains/chat/types.js';
import { finding } from '@apps/dashboard/src/pages/item/files/findings/test-findings.js';
import type { Finding } from '@apps/dashboard/src/pages/item/files/findings/model.js';

// A PR's findings in its chat (#1149, part 3): a finding's chip in the box,
// the talk about one in its block, what ronin says when an analysis ends,
// the analysis going on, and Analizar este pull request while there's
// nothing. Invented data: a coupon that leaves a cart's total below zero.

const ITEM = 'northwind/shoppingcart#7';
const UUID = '0b7c1f9e-2d4a-4c1e-9f3a-5e6d7c8b9a01';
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
    { id: ITEM, repo: 'northwind/shoppingcart', number: 7, kind: 'pr', title: 'Aplica cupones', status: 'waiting', github: 'open', runs: 0, listed: true },
  ],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};
const BUG: Finding = finding({ id: UUID });
const REF: FindingRef = {
  kind: 'finding',
  id: UUID,
  pr: 7,
  path: 'src/cart/coupon.ts',
  side: 'new',
  from: 3,
  to: 3,
  finding: 'bug',
  title: 'Puede quedar negativo',
  text: 'Un cupón mayor que el total deja el pedido en negativo.',
  sha: 'a'.repeat(40),
};
const at = '2026-12-19T10:00:00Z';
const message = (over: object) => ({ author: 'ana-dev', login: 'ana-dev', fromAgent: false, at, text: '', status: 'done', replyTo: null, ...over });

let chat: Record<string, unknown>;
let findings: Finding[] | null;
let answers: unknown[];
let presentation: unknown;
let unanalyzed: unknown;
let detail: Record<string, unknown>;
const posts: FormData[] = [];
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

const chatOf = (over: object = {}) => ({
  id: null,
  kind: 'item',
  title: null,
  repo: 'northwind/shoppingcart',
  branch: 'aplica-cupones',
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
    change: { allowed: true, reason: null },
    files: { max: 5, maxBytes: 10 * 1024 * 1024, types: ['.png'] },
  },
  ...over,
});

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  posts.length = 0;
  chat = chatOf();
  findings = [];
  answers = [];
  presentation = null;
  unanalyzed = null;
  detail = {};
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (init?.method === 'POST' && path === '/api/chat/messages') {
        posts.push(init.body as FormData);

        return json({ conversation: 'c1', n: 1 });
      }
      if (path === '/api/snapshot') return json(SNAP);
      if (path === '/api/chat') return json(chat);
      if (path.endsWith('/files/findings')) return json(findings ? { headSha: 'a'.repeat(40), findings, answers } : {});
      if (path.endsWith('/detail')) return json(detail);
      if (path.endsWith('/files/presentation')) return json({ headSha: 'a'.repeat(40), presentation, unanalyzed });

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
  history.replaceState(null, '', '/northwind/shoppingcart/pull/7');
  const { Shell } = await import('../Shell.js');
  const { queryClient, S } = await import('../state.js');
  const refs = await import('@apps/dashboard/src/lib/chat/refs.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Mensaje para ronin' })).not.toBeNull());

  return { refs, S };
}

// Long enough for the findings and the analysis to be read.
const settle = () => act(() => new Promise((done) => setTimeout(done, 100)));

const box = () => screen.getByRole('textbox', { name: 'Mensaje para ronin' }) as HTMLTextAreaElement;
const chips = () => [...document.querySelectorAll('.ctx-foot .ref')].map((c) => c.textContent);

describe('a finding added to the chat', () => {
  it('is a chip in the box with its file, line and kind, sent with the message, and taken out with its ×', async () => {
    // Arrange
    const { refs } = await open();
    act(() => refs.addChatRef(ITEM, REF));
    fireEvent.change(box(), { target: { value: '¿Por qué puede quedar negativo?' } });

    // Act
    fireEvent.keyDown(box(), { key: 'Enter' });

    // Assert
    expect(JSON.parse(String(posts[0]!.get('refs')))).toEqual([REF]);
    expect(chips()).toEqual([]);
    act(() => refs.addChatRef(ITEM, REF));
    expect(chips()).toEqual(['coupon.ts:3 · error×']);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar coupon.ts:3 · error' }));
    expect(chips()).toEqual([]);
  });

  it('goes to the finding in Archivos with a click on its chip', async () => {
    // Arrange
    const { refs, S } = await open();
    act(() => refs.addChatRef(ITEM, REF));

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'coupon.ts:3 · error' }));

    // Assert
    expect(S.doc[ITEM]).toBe('files');
  });

  it('shows the talk about it as the rest of the chat, with how the finding is now on its chip (#1199)', async () => {
    // Arrange
    findings = [{ ...BUG, status: 'resolved', resolvedBy: 'ana-dev' }];
    chat = chatOf({
      id: 'c1',
      messages: [
        message({ id: '1', n: 1, text: '¿Por qué puede quedar negativo?', refs: [REF] }),
        message({ id: '2', n: 2, author: 'ronin', login: null, fromAgent: true, text: 'Porque resta sin tope.', replyTo: 1 }),
      ],
    });

    // Act
    await open();
    const answer = await screen.findByText('Porque resta sin tope.');
    const chip = screen.getByRole('button', { name: 'coupon.ts:3 · error' }).closest('.ref') as HTMLElement;

    // Assert
    expect(answer.closest('details')).toBeNull();
    expect(chip.textContent).toBe('coupon.ts:3 · error· Resuelto');
    expect(chip.querySelector('.st.ok')).toBeTruthy();
  });
});

describe('an analysis asked in the chat', () => {
  it('ends with how many findings it left, a chip to the first, the possible errors first and how many are about what was asked', async () => {
    // Arrange
    const first = { id: UUID, path: 'src/cart/coupon.ts', line: 3 };
    const left = { count: 3, first, bugs: [first], focus: 'los cupones', onFocus: 2 };
    chat = chatOf({
      id: 'c1',
      messages: [message({ id: '4', n: 4, author: 'ronin', login: null, fromAgent: true, text: 'Quedan 3 hallazgos en el diff.', findings: left })],
    });

    // Act
    await open();
    const said = (await screen.findByText(/Quedan 3 hallazgos en el diff/)).closest('.md') as HTMLElement;

    // Assert
    expect([...said.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Quedan 3 hallazgos en el diff el primero · coupon.ts:3',
      'Primero, un error: coupon.ts:3',
      '2 tienen que ver con los cupones.',
    ]);
    expect(said.querySelectorAll('button.ref.finding')).toHaveLength(2);
  });

  it('shows as ronin working while it is made, when it was asked here', async () => {
    // Arrange
    presentation = { status: 'running', askedIn: 'c1', requestedAt: new Date().toISOString(), headSha: 'a'.repeat(40) };
    chat = chatOf({ id: 'c1', messages: [message({ id: '1', n: 1, text: 'Analiza este pull request.' })] });

    // Act
    await open();

    // Assert
    await waitFor(() =>
      expect(document.querySelector('.hz-working .sw-now')?.textContent).toMatch(
        /^(Analizando el diff|Buscando lo que merece un hallazgo|Escribiendo los hallazgos)…$/,
      ),
    );
    expect(screen.queryByRole('button', { name: 'Analizar este pull request' })).toBeNull();
  });
});

describe("the analysis of ronin's own PR (#1220)", () => {
  it('shows as ronin working while it is made, though nobody asked for it in a chat', async () => {
    // Arrange
    presentation = { status: 'running', askedIn: null, requestedAt: new Date().toISOString(), headSha: 'a'.repeat(40) };

    // Act
    await open();

    // Assert
    await waitFor(() => expect(document.querySelector('.hz-working .sw-now')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Analizar este pull request' })).toBeNull();
  });

  it('says its findings come when ronin ends reviewing its code, without offering Analizar', async () => {
    // Arrange
    detail = { internalReviewPending: true };
    unanalyzed = { commits: 1, head: 'b'.repeat(40) };

    // Act
    await open();

    // Assert
    await waitFor(() => expect(screen.queryByText('ronin está revisando su código. Los hallazgos llegan cuando termine.')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Analizar este pull request' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Analizar lo nuevo' })).toBeNull();
  });
});

describe('Analizar este pull request', () => {
  it('is over the box in an empty chat, where it does not move it (#1351)', async () => {
    // Act
    await open();
    const seed = await screen.findByRole('button', { name: 'Analizar este pull request' });
    const box = screen.getByRole('textbox', { name: 'Mensaje para ronin' });

    // Assert
    expect(seed.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is offered in an empty chat of a PR without findings, and sends the message with a click', async () => {
    // Arrange
    await open();
    const seed = await screen.findByRole('button', { name: 'Analizar este pull request' });

    // Act
    fireEvent.click(seed);

    // Assert
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.get('text')).toBe('Analiza este pull request.');
    expect(posts[0]!.get('item')).toBe(ITEM);
  });

  it('is not offered once there are findings, or an analysis', async () => {
    // Arrange
    findings = [BUG];
    await open();
    await settle();

    // Act
    const withFindings = screen.queryByRole('button', { name: 'Analizar este pull request' });
    cleanup();
    findings = [];
    presentation = { status: 'ready', askedIn: null, requestedAt: at, headSha: 'a'.repeat(40) };
    await open();
    await settle();
    const analyzed = screen.queryByRole('button', { name: 'Analizar este pull request' });

    // Assert
    expect(withFindings).toBeNull();
    expect(analyzed).toBeNull();
  });
});

describe('Analizar lo nuevo (#1149, part 4)', () => {
  it('says how many commits came after the last analysis, and sends the message with a click', async () => {
    // Arrange
    findings = [BUG];
    presentation = { status: 'ready', askedIn: null, requestedAt: at, headSha: 'a'.repeat(40), source: 'reading' };
    unanalyzed = { commits: 2, head: 'b1c2d3e4f5'.padEnd(40, '0') };
    await open();
    const line = (await screen.findByText(/2 commits nuevos sin analizar/)).closest('.hz-cline') as HTMLElement;

    // Act
    fireEvent.click(within(line).getByRole('button', { name: 'Analizar lo nuevo' }));

    // Assert
    expect(line.textContent).toContain('2 commits nuevos sin analizar · b1c2d3e');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.get('text')).toBe('Analiza lo nuevo.');
  });

  it('ends with what it did to the findings that were there, and a chip to the first new one', async () => {
    // Arrange
    const first = { id: UUID, path: 'src/cart/coupon.ts', line: 3 };
    const left = { count: 1, first, bugs: [], commits: 1, fixed: 2, still: 1 };
    chat = chatOf({
      id: 'c1',
      messages: [message({ id: '4', n: 4, author: 'ronin', login: null, fromAgent: true, text: 'Se analizó 1 commit.', findings: left })],
    });

    // Act
    await open();
    const said = (await screen.findByText(/Se analizó 1 commit/)).closest('.md') as HTMLElement;

    // Assert
    expect([...said.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Se analizó 1 commit: 2 resueltos, 1 sigue, 1 nuevo. el primero nuevo · coupon.ts:3',
    ]);
  });
});

describe('an answer that marked the code (#1149, part 5)', () => {
  it('has a chip to each mark, a green line while it is the one looked at, and becomes it with a click', async () => {
    // Arrange
    const roles = { id: 'f2', path: 'src/coupons/controller.ts', line: 4, kind: 'covered' };
    const service = { id: 'f3', path: 'src/coupons/service.ts', line: 12, kind: 'covered' };
    findings = [finding({ id: 'f2', kind: 'covered' }), finding({ id: 'f3', kind: 'covered' })];
    answers = [
      { conversation: 'c1', n: 3, ids: ['f3'] },
      { conversation: 'c1', n: 1, ids: ['f2'] },
    ];
    const ronin = (n: number, text: string, replyTo: number, marks: object[]) =>
      message({ id: String(n), n, author: 'ronin', login: null, fromAgent: true, text, replyTo, marks: { answerTo: replyTo, marks } });
    chat = chatOf({
      id: 'c1',
      messages: [
        message({ id: '1', n: 1, text: '¿Quién puede aplicar un cupón?' }),
        ronin(2, 'Solo cajeros y administradores.', 1, [roles]),
        message({ id: '3', n: 3, text: '¿Y si el cupón venció?' }),
        ronin(4, 'Se rechaza en el servicio.', 3, [service]),
      ],
    });
    await open();
    await settle();
    const first = (await screen.findByText('Solo cajeros y administradores.')).closest('.hz-answer') as HTMLElement;
    const last = screen.getByText('Se rechaza en el servicio.').closest('.hz-answer') as HTMLElement;
    const before = [first.classList.contains('on'), last.classList.contains('on')];

    // Act
    fireEvent.click(first);

    // Assert
    expect(before).toEqual([false, true]);
    expect(within(first).getByRole('button').textContent).toBe('controller.ts:4');
    await waitFor(() => expect(first.classList.contains('on')).toBe(true));
    expect(last.classList.contains('on')).toBe(false);
  });
});
