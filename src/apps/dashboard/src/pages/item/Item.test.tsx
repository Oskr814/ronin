// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { filesKey, type FilesRead } from './files/model.js';
import { Item } from './Item.js';
import type { ItemDetail, ItemRun, SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { detail, doc, headAction, inMenu, item, itemRead, NOW, type ItemRead } from './test-view.js';
import { commandsKey, S } from '@apps/dashboard/src/shell/state.js';

// The item's page on what the shell read of it: what it draws, its keys,
// and the bodies it sends.

const SEEN = { state: 'Todo', assignee: null };
let posted: Array<[string, unknown]> = [];
let clicks: Array<{ what: string; ms: number }> = [];
let asked: string[] = [];
let snap: unknown;
// A write held until it's let go, and one GitHub says no to (#368).
let gate: Promise<void> | null = null;
let failNext: string | null = null;
let failStatus = 502;
// What Delegar a ronin offers to run with (#1137): nothing, unless a test says.
let runChoices: unknown = {};
beforeEach(() => {
  runChoices = {};
  gate = null;
  failNext = null;
  failStatus = 502;
  posted = [];
  clicks = [];
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (!init?.method || init.method === 'GET') {
        asked.push(url);
        // Archivos, read again after a review; the item and the snapshot, after writing.
        if (url.endsWith('/files/mine')) return json({ viewed: [], review: null });
        if (url.endsWith('/files')) return json({ pr: 42, author: 'beto-dev', headSha: 'abc', files: [], threads: [] });
        if (url.endsWith('/detail')) return json(detail());
        if (url.endsWith('/preview-vars')) return json({ vars: [], suggested: ['API_TOKEN'], up: false });
        if (url === '/api/snapshot') return json(snap);
        // The agents and models Delegar a ronin offers (#1137).
        if (url.includes('/run-choices')) return json(runChoices);
        // What Delegar a ronin offers as its base (#1040).
        if (url.includes('/branches'))
          return json({
            root: 'main',
            branches: [
              { name: 'main', committedAt: null, change: null },
              { name: 'ronin/eng-11-total', committedAt: null, change: { number: 41, title: 'Suma el envío', key: 'ENG-11' } },
            ],
          });
        return json({});
      }
      // The time of a click (#368), apart from what the page writes.
      if (url === '/api/timings') {
        clicks.push(JSON.parse(String(init?.body ?? 'null')) as { what: string; ms: number });
        return json({});
      }
      // Delegar reads the issue in its tracker first (#1146).
      if (url.endsWith('/delegate-check')) return json({ stop: null, changed: [], now: SEEN });
      posted.push([url, JSON.parse(String(init?.body ?? 'null'))]);
      if (gate) await gate;
      if (failNext) {
        const error = failNext;
        failNext = null;
        return new Response(JSON.stringify({ error }), { status: failStatus, headers: { 'Content-Type': 'application/json' } });
      }
      return json({ url: 'https://github.com/acme/tienda/pull/42#issuecomment-1' });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

function show(read: ItemRead = {}, files?: FilesRead) {
  const shown = itemRead(read);
  snap = shown.snap;
  const page = showPage(<Item id={shown.id} />, {
    shell: testShell(),
    snap: shown.snap,
    data: [...shown.data, ...(files ? [[filesKey(shown.id), files] as [string[], unknown]] : [])],
  });
  return page;
}
// The preview's panel, under its chip's ▾ (#1082).
const openPreview = (container: HTMLElement) => fireEvent.click(container.querySelector('#pvchip button[aria-haspopup]')!);
// The tab the page shows.
const tab = () => document.querySelector('.doctab[aria-selected="true"]')?.textContent;
// A person's PR on its issue: reviewed here, not decided.
const person = detail({
  pr: doc({
    number: 42,
    title: 'Teléfono en la ficha',
    author: 'beto-dev',
    url: 'https://github.com/acme/tienda/pull/42',
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'telefono',
    isDraft: true,
    reviewDecision: '',
    decisions: [],
  }),
});

const actions = [
  inMenu({
    id: 'preview' as const,
    label: 'Levantar una preview',
    command: '/preview',
    help: 'Levanta la app.',
    target: 42,
    text: { required: false, label: 'Qué preparar', placeholder: '' },
    apps: ['backoffice', 'tienda'],
    app: 'tienda',
    preview: '@ronin-bot /preview {app} …',
  }),
];

describe('an item’s page', () => {
  it('shows ronin’s PR in its sections, and goes to another tab with its number', () => {
    const { container } = show();
    expect([...container.querySelectorAll('.psec h3')].map((h) => h.textContent)).toEqual(['Qué se pidió', 'Decisiones propias']);
    expect(container.querySelector('.psec.decis')).not.toBeNull();
    fireEvent.keyDown(document, { key: '2' });
    expect(tab()).toBe('Issue');
  });

  it('offers following it as an icon after the breadcrumb, not among the actions', () => {
    const { container } = show();

    const follow = container.querySelector('.head .crumb button.follow-icon');

    expect(follow?.getAttribute('aria-label')).toBe('Seguir');
    expect(follow?.textContent).toBe('');
    expect(container.querySelector('.head .state .follow')).toBeNull();
  });

  // #194: what ronin's internal review asks a person stands out too.
  it('shows the questions of ronin’s PR as a section of their own, standing out', () => {
    const body = '## Qué se pidió\nEl teléfono.\n\n## Preguntas\n1. ¿Va también en el listado?';
    const { container } = show({
      detail: detail({
        pr: doc({
          number: 42,
          title: 'Teléfono en la ficha',
          author: 'ronin-bot',
          url: 'https://github.com/acme/tienda/pull/42',
          body,
          mergeable: 'MERGEABLE',
          baseRefName: 'main',
          headRefName: 'ronin/41/slice-1',
          isDraft: false,
          reviewDecision: '',
          decisions: [],
        }),
      }),
    });
    expect(container.querySelector('.psec.decis h3')?.textContent).toBe('Preguntas');
  });

  // #740: the sections of a short description; an older PR keeps its own.
  it('shows what the PR delivers and what to look at, which stands out', () => {
    const body = '## Qué entrega\nEl teléfono en la ficha.\n\n## Para revisar\n- Se ve también en el listado.\n\n## Cómo se verificó\nTests.';
    const { container } = show({
      detail: detail({
        pr: doc({
          number: 42,
          title: 'Teléfono en la ficha',
          author: 'ronin-bot',
          url: 'https://github.com/acme/tienda/pull/42',
          body,
          mergeable: 'MERGEABLE',
          baseRefName: 'main',
          headRefName: 'ronin/41/slice-1',
          isDraft: false,
          reviewDecision: '',
          decisions: [],
        }),
      }),
    });

    expect([...container.querySelectorAll('.psec h3')].map((h) => h.textContent)).toEqual(['Qué entrega', 'Para revisar', 'Cómo se verificó']);
    expect(container.querySelector('.psec.decis h3')?.textContent).toBe('Para revisar');
  });

  it('puts the questions under the head, answered with their options or in words, and warns on approving', async () => {
    const questions = [
      { text: '¿Va también en el listado?', options: ['Sí, en las dos', 'No, solo en la ficha'] },
      { text: '¿Con código de país?', options: [] },
    ];
    const { container } = show({ detail: { ...detail(), questions } });
    expect(container.querySelector('.pqs h3')?.textContent).toContain('2 preguntas para ti');
    fireEvent.click(screen.getByRole('button', { name: 'No, solo en la ficha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Responder' }));
    fireEvent.change(container.querySelector('.pqs textarea')!, { target: { value: 'Sí, +504' } });
    fireEvent.click(screen.getByRole('button', { name: /^Aprobar/ }));
    expect(container.querySelector('.drop .dt')?.textContent).toContain('Tiene 2 preguntas sin responder');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar 2 respuestas' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      '/api/items/acme%2Ftienda%2341/decision',
      {
        decision: 'answer',
        text: 'Respuestas a las preguntas de la descripción:\n\n1. ¿Va también en el listado?\n   Respuesta: No, solo en la ficha\n2. ¿Con código de país?\n   Respuesta: Sí, +504',
      },
    ]);
    await waitFor(() => expect(container.querySelector('.pqs-sent')).not.toBeNull());
  });

  describe("an issue's questions (#661)", () => {
    const issueQuestions = [
      { text: '¿Cuentan los pacientes?', options: ['Sí', 'No, solo el personal'] },
      { text: '¿Se excluyen los demo?', options: ['Sí', 'No'] },
    ];
    const unblock = inMenu({
      id: 'unblock' as const,
      label: 'Destrabar',
      command: 'ronin:in-progress',
      help: '',
      target: 41,
      primary: true,
      text: { required: false, label: 'Tu respuesta', placeholder: '' },
      preview: '…',
      direct: true,
    });
    const answer = async (container: HTMLElement) => {
      fireEvent.click(screen.getByRole('button', { name: 'No, solo el personal' }));
      fireEvent.click(screen.getByRole('button', { name: 'Enviar la respuesta' }));
      await waitFor(() => expect(posted).toHaveLength(1));
      return container.querySelector('.pqs h3 .m')?.textContent;
    };
    const said = 'Respuestas a las preguntas del issue:\n\n1. ¿Cuentan los pacientes?\n   Respuesta: No, solo el personal';

    it('keeps the answers in ronin, not on GitHub, when the issue is not blocked', async () => {
      const { container } = show({ detail: { ...detail(), issueQuestions } });

      const why = await answer(container);

      expect(why).toBe('se leen al trabajar en el issue');
      expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/answers', { text: said }]);
    });

    it('unblocks a blocked issue with the answers, in one step', async () => {
      const { container } = show({ detail: { ...detail(), issueQuestions, actions: [unblock] } });

      const why = await answer(container);

      expect(why).toBe('el trabajo sigue cuando las respondas');
      expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/actions', { action: 'unblock', text: said }]);
    });

    it('asks the questions a run left in its block, not on the issue, and answering unblocks it (#1189)', async () => {
      const block = {
        at: '2026-10-21T13:00:00Z',
        reason: 'ronin necesita información',
        url: 'https://github.com/acme/tienda/issues/41',
        waitingFor: 'answer' as const,
        questions: issueQuestions,
      };
      const { container } = show({ item: { status: 'blocked', block }, detail: { ...detail(), actions: [unblock] } } as Parameters<typeof show>[0]);

      const why = await answer(container);

      expect(why).toBe('el trabajo sigue cuando las respondas');
      expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/actions', { action: 'unblock', text: said }]);
    });

    it("doesn't ask again what was answered", () => {
      const shown = itemRead({ detail: { ...detail(), issueQuestions } });
      const done = {
        id: '5',
        repo: 'acme/tienda',
        number: 41,
        kind: 'issue-answers',
        args: { text: said },
        requestedBy: 'ana-dev',
        status: 'done',
        messages: [],
        runId: null,
        runIds: [],
        error: null,
        createdAt: '2026-10-21T14:00:00Z',
        startedAt: null,
        finishedAt: null,
      };

      const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), [done]]] });

      expect([...container.querySelectorAll('.pqs li .md')].map((q) => q.textContent?.trim())).toEqual(['¿Se excluyen los demo?']);
    });
  });

  it('has no Ajustar: a change is asked of the companion, and P opens nothing', () => {
    // Arrange
    show();

    // Act
    fireEvent.keyDown(document, { key: 'p' });

    // Assert
    expect(screen.queryByRole('button', { name: /^Ajustar/ })).toBeNull();
    expect(document.querySelector('.drop')).toBeNull();
  });

  it("offers, on an issue with its PR, the PR's actions on the PR's tabs and the issue's on its tab", () => {
    const both = [...actions, inMenu({ id: 'close-issue' as const, label: 'Cerrar el issue', command: 'close', help: '', target: 41, preview: '' })];
    const shown = () => [...document.querySelectorAll('[data-action]')].map((b) => b.getAttribute('data-action'));
    show({ detail: { ...person, actions: both }, doc: 'pr' });
    fireEvent.keyDown(document, { key: 'm' });
    expect(shown()).toEqual(['preview', 'start-review']);
    cleanup();
    show({ detail: { ...person, actions: both }, doc: 'issue' });
    fireEvent.keyDown(document, { key: 'm' });
    expect(shown()).toEqual(['start-review', 'close-issue']);
  });

  it('reads the item again from Actualizar, on any tab and without a dialog (#1293)', async () => {
    // Arrange
    const refresh = inMenu({ id: 'refresh' as const, label: 'Actualizar', command: 'volver a leer', help: '', preview: '' });
    show({ detail: { ...person, actions: [refresh] }, doc: 'pr' });
    fireEvent.keyDown(document, { key: 'm' });

    // Act
    fireEvent.click(document.querySelector('[data-action="refresh"]')!);

    // Assert
    await waitFor(() => expect(posted.map(([, body]) => body)).toEqual([{ action: 'refresh' }]));
    await waitFor(() => expect(asked.some((url) => url.endsWith('/detail'))).toBe(true));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers Destrabar on every tab of a blocked issue, with the reason in a bar under its head (#491)', () => {
    const unblock = inMenu({
      id: 'unblock' as const,
      label: 'Destrabar',
      command: 'ronin:in-progress',
      help: '',
      target: 41,
      primary: true,
      text: { required: false, label: 'Tu respuesta', placeholder: '' },
      preview: '…',
    });

    const { container } = show({ detail: { ...person, actions: [...actions, unblock] }, doc: 'pr' });
    fireEvent.click(screen.getByRole('button', { name: 'Destrabar' }));

    expect(container.querySelector('.blockbar')?.textContent).toContain('Bloqueado.');
    expect(document.getElementById('dlg-text')).not.toBeNull();
  });

  it("offers, on every tab, sending again or discarding the writes that didn't go out to GitHub", () => {
    const write = (id: 'retry-writes' | 'discard-writes', label: string) =>
      inMenu({ id, label, command: 'outbox', help: '', target: 41, preview: '', direct: true });
    const stuckWrites = [
      { number: 41, expired: false, writes: [{ operation: 'issues.reflectState', what: 'el estado del issue', error: 'forbidden: sin permiso' }] },
    ];

    const { container } = show({
      detail: { ...person, stuckWrites, actions: [...actions, write('retry-writes', 'Reintentar'), write('discard-writes', 'Descartar')] },
      doc: 'pr',
    });
    fireEvent.keyDown(document, { key: 'm' });
    const offered = screen.getAllByRole('menuitem').map((b) => b.className);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(container.querySelector('.blockbar')?.textContent).toContain('No salió a GitHub. el estado del issue: forbidden: sin permiso.');
    expect(offered.at(-1)).toBe('danger');
    expect(document.getElementById('dlg-yes')?.textContent).toBe('Reintentar');
  });

  it("says when ronin's internal review did not run on the PR (#491)", () => {
    const { container } = show({ detail: { ...person, internalReviewFailed: true }, doc: 'pr' });

    expect(container.querySelector('.head .state')?.textContent).toContain('la review interna no corrió');
  });

  it('asks for an action from the menu: M, its number, the text and the app', async () => {
    show({ detail: { ...person, actions }, doc: 'pr' });
    fireEvent.keyDown(document, { key: 'm' });
    fireEvent.keyDown(document, { key: '1' });
    fireEvent.change(document.getElementById('dlg-text')!, { target: { value: 'un pedido con envío' } });
    fireEvent.change(document.getElementById('dlg-app')!, { target: { value: 'backoffice' } });
    expect(document.getElementById('dlg-prev')!.textContent?.trim()).toBe('@ronin-bot /preview backoffice un pedido con envío');
    fireEvent.click(document.getElementById('dlg-yes')!);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/actions', { action: 'preview', text: 'un pedido con envío', app: 'backoffice' }]);
    // On the PR it went to.
    await waitFor(() => expect(tab()).toBe('Pull request #42'));
    expect(document.getElementById('layer')).toBeNull();
  });

  it('asks for a preview from scratch only from the action that says so (#1073)', async () => {
    // Arrange
    const again = actions.map((one) => ({ ...one, label: 'Levantar de cero la preview', rebuilds: { current: true } }));
    show({ detail: { ...person, actions: again }, doc: 'pr' });
    fireEvent.keyDown(document, { key: 'm' });
    fireEvent.keyDown(document, { key: '1' });

    // Act
    fireEvent.click(document.getElementById('dlg-yes')!);

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]![1]).toEqual({ action: 'preview', app: 'tienda', fresh: true });
  });

  it('gives the preview the variables written in its dialog, before asking for it (#1162)', async () => {
    // Arrange
    const direct = actions.map((one) => ({ ...one, direct: true }));
    show({ detail: { ...person, actions: direct }, doc: 'pr' });
    fireEvent.keyDown(document, { key: 'm' });
    fireEvent.keyDown(document, { key: '1' });
    fireEvent.click(await screen.findByRole('button', { name: 'API_TOKEN' }));

    // Act
    fireEvent.change(screen.getByLabelText('Valor de API_TOKEN'), { target: { value: 'valor-reconocible' } });
    fireEvent.click(document.getElementById('dlg-yes')!);

    // Assert
    await waitFor(() => expect(posted.length).toBe(2));
    expect(posted[0]![0]).toMatch(/\/preview-vars$/);
    expect(posted[0]![1]).toEqual({ set: [{ name: 'API_TOKEN', value: 'valor-reconocible' }], remove: [], restart: false });
    expect(posted[1]).toEqual(['/api/items/acme%2Ftienda%2341/actions', { action: 'preview', app: 'tienda' }]);
  });

  it('asks a preview straight to ronin (#446): its chip at once, nothing in the conversation', async () => {
    const direct = [{ ...actions[0], direct: true }];
    const command = {
      id: '7',
      repo: 'acme/tienda',
      number: 42,
      kind: 'preview',
      args: { app: 'tienda' },
      requestedBy: 'ana-dev',
      status: 'queued',
      messages: [],
      runId: null,
      runIds: [],
      error: null,
      createdAt: new Date(NOW).toISOString(),
      startedAt: null,
      finishedAt: null,
    };
    const fetch = vi.mocked(globalThis.fetch);
    const answer = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (input, init) =>
      init?.method === 'POST' && String(input).endsWith('/actions')
        ? (posted.push([String(input), JSON.parse(String(init.body))]),
          new Response(JSON.stringify({ command, existing: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        : // Its runs read again: the command among them, as the server keeps it.
          String(input) === '/api/items/acme%2Ftienda%2341'
          ? new Response(JSON.stringify({ runs: [], commands: [command] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
          : answer(input, init),
    );
    const { container, shell } = show({ detail: { ...person, actions: direct }, doc: 'pr' });
    fireEvent.keyDown(document, { key: 'm' });
    fireEvent.keyDown(document, { key: '1' });
    expect(document.getElementById('dlg-said')!.textContent).toContain('Lo pides como');
    expect(document.getElementById('dlg-prev')!.hidden).toBe(true);
    expect(document.getElementById('dlg-yes')!.textContent).toBe('Pedir');
    fireEvent.click(document.getElementById('dlg-yes')!);
    expect(document.getElementById('layer')).toBeNull();
    // Its chip says it's on its way: the runs' chip doesn't too (#519, #1082).
    await waitFor(() => expect(container.querySelector('#pvchip .chip')?.textContent).toBe('levantando la preview… ▾'));
    expect(container.querySelector('#pvchip .chip .dot.live')).not.toBeNull();
    expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/actions', { action: 'preview', app: 'tienda' }]);
    expect(container.querySelector('.ev.pending')).toBeNull();
    expect(shell.toast).toHaveBeenCalledWith('Listo: pediste preview de tienda en #42. La respuesta queda en Corridas.');

    openPreview(container);

    expect(container.querySelector('.pvt .chip')?.textContent).toBe('levantándose');
    expect(screen.queryByRole('button', { name: 'Levantar la preview' })).toBeNull();
    expect(container.querySelector('.head .run-l')).toBeNull();
    expect(container.querySelector('.pvt-top')?.textContent).toContain('pedida ');
    expect(container.querySelector('.pvt-note')?.textContent).toContain('En cola');
    // Its story isn't there: the runs are in Corridas.
    expect(container.querySelector('.pvt-tl')).toBeNull();
  });

  it('says how many files the PR changes before reading them, and in the head whether the preview is up (#656, #1082)', () => {
    const preview = { prNumber: 42, appName: 'tienda', url: 'https://preview.example.com', sha: 'abc' };
    const read = detail();
    const counters = (container: HTMLElement) => [...container.querySelectorAll('.doctab')].map((t) => t.textContent);

    const page = show({ item: { preview }, detail: { ...read, pr: { ...read.pr!, changedFiles: 7 } } }).container;
    const up = [counters(page), page.querySelector('#pvchip .chip')?.className];
    cleanup();
    const preparing = show({ item: { preview: { ...preview, preparing: true } } }).container.querySelector('#pvchip .chip')?.textContent;

    expect(up).toEqual([['Pull request #42', 'Issue', 'Archivos7', 'Corridas'], 'chip ok']);
    expect(preparing).toBe('preview lista, preparando los datos ↗▾');
  });

  it("puts what was asked of ronin among each tab's comments, from ronin's database, newest first (#659)", () => {
    const asked = (id: string, number: number, kind: string, createdAt: string, text?: string) => ({
      id,
      repo: 'acme/tienda',
      number,
      kind,
      args: text ? { text } : {},
      requestedBy: 'ana-dev',
      status: 'done',
      messages: [{ at: createdAt, text: 'Listo.' }],
      runId: null,
      runIds: [],
      error: null,
      createdAt,
      startedAt: createdAt,
      finishedAt: createdAt,
    });
    const read = detail();
    const comment = (createdAt: string, body: string) => ({ author: 'beto-dev', body, createdAt, url: `https://github.com/acme/tienda/pull/42#${createdAt}` });
    const shown = itemRead({
      detail: { ...read, pr: { ...read.pr!, comments: [comment('2026-10-21T10:00:00Z', 'Primero'), comment('2026-10-21T12:00:00Z', 'Tercero')] } },
      doc: 'pr',
    });
    const commands = [asked('8', 42, 'adjust', '2026-10-21T11:00:00Z', 'Segundo'), asked('9', 41, 'unblock', '2026-10-21T09:00:00Z', 'Del issue')];
    const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), commands]] });
    const entries = () =>
      [...container.querySelectorAll('.conv .comments > article')].map((a) =>
        a.classList.contains('request') ? `pedido: ${a.querySelector('.ev-what')?.textContent}` : a.querySelector('.md')?.textContent?.trim(),
      );

    const onPr = entries();
    const count = container.querySelector('.conv > h3 .c')?.textContent;
    fireEvent.click(screen.getByRole('tab', { name: /^Issue/ }));
    const onIssue = entries();

    expect(onPr).toEqual(['Tercero', 'pedido: un ajuste', 'Primero']);
    expect(count).toBe('3');
    expect(onIssue).toEqual(['pedido: destrabarlo']);
  });

  it('shows only the latest of what was asked again in the conversation: a preview up and down is one entry, Corridas keeps all', () => {
    const asked = (id: string, kind: string, minute: number) => ({
      id,
      repo: 'acme/tienda',
      number: 42,
      kind,
      args: kind === 'preview' ? { app: 'tienda' } : {},
      requestedBy: 'ana-dev',
      status: 'done',
      messages: [],
      runId: null,
      runIds: [],
      error: null,
      createdAt: `2026-10-21T14:${String(minute).padStart(2, '0')}:00Z`,
      startedAt: null,
      finishedAt: null,
    });
    // Newest first, as the API gives them.
    const commands = [
      asked('6', 'preview', 50),
      asked('5', 'preview-stop', 40),
      asked('4', 'resolve-conflicts', 35),
      asked('3', 'preview', 30),
      asked('2', 'preview-stop', 20),
      asked('1', 'preview', 10),
    ];
    const shown = itemRead({ doc: 'pr' });
    const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), commands]] });

    const entries = [...container.querySelectorAll('.conv .ev.request')].map((c) => c.getAttribute('data-command'));
    const again = container.querySelector('.conv .ev.request .ev-again')?.textContent;

    expect(entries).toEqual(['6', '4']);
    expect(again).toBe('Pedida 3 veces y bajada 2 veces · Corridas');
  });

  it('keeps every adjustment in the conversation, each with its words, where it was asked (#703)', () => {
    const asked = (id: string, minute: number, text: string) => ({
      id,
      repo: 'acme/tienda',
      number: 42,
      kind: 'adjust',
      args: { text },
      requestedBy: 'ana-dev',
      status: 'done',
      messages: [{ at: '', text: `Hecho: ${text}` }],
      runId: null,
      runIds: [],
      error: null,
      createdAt: `2026-10-21T14:${minute}:00Z`,
      startedAt: null,
      finishedAt: null,
    });
    const commands = [asked('3', 30, 'Tercero'), asked('2', 20, 'Segundo'), asked('1', 10, 'Primero')];
    const shown = itemRead({ doc: 'pr' });
    const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), commands]] });

    const entries = [...container.querySelectorAll('.conv .ev.request')].map((c) => [c.getAttribute('data-command'), c.querySelector('.ev-ask')?.textContent]);
    const again = container.querySelector('.conv .ev.request .ev-again');

    expect(entries).toEqual([
      ['3', '«Tercero»'],
      ['2', '«Segundo»'],
      ['1', '«Primero»'],
    ]);
    expect(again).toBeNull();
  });

  it('marks in red only what failed, and offers the run live while it goes', () => {
    const asked = (id: string, kind: string, status: string, over: Record<string, unknown> = {}) => ({
      id,
      repo: 'acme/tienda',
      number: 42,
      kind,
      args: {},
      requestedBy: 'ana-dev',
      status,
      messages: [],
      runId: null,
      runIds: [],
      error: null,
      createdAt: `2026-10-21T14:${id}0:00Z`,
      startedAt: `2026-10-21T14:${id}0:00Z`,
      finishedAt: null,
      ...over,
    });
    const live = {
      runId: 'r1',
      repo: 'acme/tienda',
      taskType: 'fix-comments',
      label: '',
      account: 'a',
      worktree: '/w',
      startedAt: '2026-10-21T14:50:00Z',
      state: 'running' as const,
      steps: 3,
    };
    const shown = itemRead({ doc: 'pr', runs: [live] });
    const commands = [
      asked('5', 'adjust', 'running', { args: { text: 'Mover el teléfono' }, runId: 'r1', runIds: ['r1'] }),
      asked('4', 'resolve-conflicts', 'failed', { error: 'No sé cuál vale.' }),
    ];
    const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), commands]] });
    const [going, failed] = [...container.querySelectorAll('.conv .ev.request')];

    const goingSays = [
      going!.querySelector('.ev-state')?.className,
      going!.querySelector('.ev-ask')?.textContent,
      going!.querySelector('.ev-links button')?.textContent,
    ];
    const failedSays = [
      failed!.querySelector('.ev-state')?.className,
      failed!.querySelector('.ev-icon')?.className,
      failed!.querySelector('.ev-box')?.className,
      failed!.querySelector('.ev-box p')?.textContent,
    ];

    expect(goingSays).toEqual(['ev-state', '«Mover el teléfono»', 'Ver en vivo']);
    expect(failedSays).toEqual(['ev-state crit', 'ev-icon crit', 'ev-box fail', 'No sé cuál vale.']);
  });

  it('comments under the conversation, as on GitHub: c goes to the box, Ctrl+Enter sends it', async () => {
    const { shell } = show({ detail: person, doc: 'issue' });
    fireEvent.keyDown(document, { key: 'c' });
    const box = document.getElementById('dcomment') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: 'El caso es con un cliente sin pedidos' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/comment', { on: 'issue', text: 'El caso es con un cliente sin pedidos' }]);
    await waitFor(() => expect(box.value).toBe(''));
    expect(shell.toast).toHaveBeenCalledWith('Listo: comentaste en #41.', 'https://github.com/acme/tienda/pull/42#issuecomment-1');
    // Once the item is read again, the page says how long it took (#368).
    await waitFor(() => expect(clicks).toEqual([{ what: 'comentar', ms: expect.any(Number) }]));
    // Esc leaves the box, and the keys are the page's again: on the PR's tab, it goes to the PR.
    fireEvent.keyDown(box, { key: 'Escape' });
    fireEvent.keyDown(document, { key: '1' });
    expect(tab()).toBe('Pull request #42');
    fireEvent.change(document.getElementById('dcomment')!, { target: { value: 'Se ve bien' } });
    fireEvent.click(document.getElementById('dcomment-send')!);
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual(['/api/items/acme%2Ftienda%2341/comment', { on: 'pr', text: 'Se ve bien' }]);
  });

  it("shows a GitHub issue outside the workspace's tracker without a box to comment from, nor closing it with its PR (#1294)", () => {
    const old = { ...person, pr: { ...person.pr!, isDraft: false }, issue: { ...person.issue!, readOnly: true as const }, actions: [headAction('close-pr')] };

    show({ detail: old, doc: 'issue' });
    const note = screen.getByText(/aquí solo se puede leer/);
    const box = document.getElementById('dcomment');
    fireEvent.keyDown(document, { key: 'x' });

    expect(note).toBeTruthy();
    expect(box).toBeNull();
    expect(document.getElementById('dtext')).toBeTruthy();
    expect(document.getElementById('dissue')).toBeNull();
  });

  it('shows a work of another tracker by its key, with its comments there and no box to comment from here (#501, B5b)', () => {
    const work = detail({
      ref: { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' }, pr: 42 },
      issue: undefined,
      work: {
        tracker: 'Linear',
        key: 'ENG-12',
        title: 'El total del carrito',
        body: 'Que sume el envío.',
        url: 'https://linear.app/northwind/issue/ENG-12',
        status: 'open',
        stateName: 'In Progress',
        comments: [{ author: 'Ana', body: 'Falta el envío', createdAt: new Date(NOW).toISOString(), url: 'https://linear.app/northwind/comment/1' }],
      },
    } as Partial<ItemDetail>);

    show({ item: { id: 'tienda/ENG-12', number: undefined, key: 'ENG-12', title: 'El total del carrito' }, detail: work, doc: 'issue' });

    expect(document.querySelector('h1 .n')?.textContent).toBe('ENG-12');
    expect(screen.getByText('ENG-12 en Linear ↗')).toBeTruthy();
    expect(screen.getByText('Falta el envío')).toBeTruthy();
    expect(screen.getByText(/Para comentar, hazlo en Linear/)).toBeTruthy();
    expect(document.getElementById('dcomment')).toBeNull();
  });

  it('opens the PR of a work whose tracker the workspace no longer uses, without an Issue tab (#1001)', () => {
    // Arrange
    const orphan = detail({
      ref: { kind: 'work', id: 'tienda/SAN-30', key: 'SAN-30', tracker: { connectionId: 'c', kind: 'work', id: 'x' }, pr: 42 },
      issue: undefined,
    });

    // Act
    const { container } = show({
      item: { id: 'tienda/SAN-30', number: undefined, key: 'SAN-30', title: 'El total del carrito' },
      detail: orphan,
      doc: 'issue',
    });

    // Assert
    expect([...container.querySelectorAll('.doctab')].map((t) => t.textContent)).toEqual(['Pull request #42', 'Archivos', 'Corridas']);
    expect(tab()).toBe('Pull request #42');
    expect([...container.querySelectorAll('.psec h3')].map((h) => h.textContent)).toEqual(['Qué se pidió', 'Decisiones propias']);
  });

  it('says there is no issue when its tab has none to show (#1001)', () => {
    // Arrange
    const empty = detail({ ref: { kind: 'issue', number: 41 }, issue: undefined, pr: undefined });

    // Act
    show({ detail: empty, doc: 'issue' });

    // Assert
    expect(screen.getByText('Sin issue que mostrar.')).toBeTruthy();
  });

  it('opens an issue of another tracker that ronin does not have yet, and delegates it from Acciones in the repo chosen (#699)', async () => {
    const assign = inMenu({
      id: 'assign' as const,
      label: 'Delegar',
      command: 'delegar',
      help: 'Lo toma enseguida.',
      primary: true,
      repos: ['acme/tienda', 'acme/web'],
      preview: '',
    });
    const pending = detail({
      ref: { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' } },
      issue: undefined,
      pr: undefined,
      work: {
        tracker: 'Linear',
        key: 'ENG-12',
        title: 'El total del carrito',
        body: 'Que sume el envío.',
        url: 'https://linear.app/northwind/issue/ENG-12',
        status: 'open',
        stateName: 'Todo',
        comments: [],
      },
      actions: [assign],
    } as Partial<ItemDetail>);
    const { shell } = show({
      item: { id: 'tienda/ENG-12', number: undefined, key: 'ENG-12', title: 'El total del carrito', status: 'open', listed: false, pr: undefined },
      detail: pending,
      doc: 'issue',
    });

    const page = screen.getByText('ENG-12 en Linear ↗');
    fireEvent.click(screen.getByRole('button', { name: 'Delegar' }));
    const unpicked = [(document.getElementById('dlg-repo') as HTMLSelectElement).value, (document.getElementById('dlg-yes') as HTMLButtonElement).disabled];
    fireEvent.change(document.getElementById('dlg-repo')!, { target: { value: 'acme/web' } });
    await waitFor(() => expect(document.getElementById('dlg-base-line')!.textContent).toBe('La rama principal'));
    const said = document.getElementById('dlg-said')!.textContent;
    await waitFor(() => expect((document.getElementById('dlg-yes') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true });

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(page).toBeTruthy();
    expect(unpicked).toEqual(['', true]);
    expect(said).toContain('en web: Linear lo muestra delegado, sin comentario');
    expect(posted[0]).toEqual(['/api/items/tienda%2FENG-12/actions', { action: 'assign', repo: 'acme/web', seen: SEEN }]);
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Listo: lo delegaste. Empieza enseguida.'));
  });

  it("starts Delegar in the repo of the issue's project, not in the workspace's first one", async () => {
    // Arrange
    const assign = inMenu({
      id: 'assign' as const,
      label: 'Delegar',
      command: 'delegar',
      help: 'Lo toma enseguida.',
      primary: true,
      repos: ['acme/tienda', 'acme/web'],
      repo: 'acme/web',
      preview: '',
    });
    const pending = detail({
      ref: { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' } },
      issue: undefined,
      pr: undefined,
      work: { tracker: 'Linear', key: 'ENG-12', title: 'El PDF', body: '', url: '', status: 'open', stateName: 'Todo', comments: [] },
      actions: [assign],
    } as Partial<ItemDetail>);
    show({
      item: { id: 'tienda/ENG-12', number: undefined, key: 'ENG-12', title: 'El PDF', status: 'open', listed: false, pr: undefined },
      detail: pending,
      doc: 'issue',
    });

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Delegar' }));
    await waitFor(() => expect(document.getElementById('dlg-base-line')!.textContent).toBe('La rama principal'));
    await waitFor(() => expect((document.getElementById('dlg-yes') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true });

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual(['/api/items/tienda%2FENG-12/actions', { action: 'assign', repo: 'acme/web', seen: SEEN }]);
  });

  it('delegates it on the branch picked as its base, and only on one the repository has (#1040)', async () => {
    const assign = inMenu({ id: 'assign' as const, label: 'Delegar', command: 'delegar', help: 'Lo toma enseguida.', primary: true, preview: '' });
    const pending = detail({
      ref: { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' } },
      issue: undefined,
      pr: undefined,
      work: { tracker: 'Linear', key: 'ENG-12', title: 'El PDF', body: '', url: '', status: 'open', stateName: 'Todo', comments: [] },
      actions: [assign],
    } as Partial<ItemDetail>);
    show({
      item: { id: 'tienda/ENG-12', number: undefined, key: 'ENG-12', title: 'El PDF', status: 'open', listed: false, pr: undefined },
      detail: pending,
      doc: 'issue',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegar' }));
    const field = await waitFor(() => screen.getByRole('combobox'));
    await waitFor(() => expect(document.getElementById('dlg-base-line')!.textContent).toBe('La rama principal'));

    fireEvent.change(field, { target: { value: 'no-existe' } });
    const missing = [document.getElementById('dlg-base-line')!.textContent, (document.getElementById('dlg-yes') as HTMLButtonElement).disabled];
    fireEvent.change(field, { target: { value: 'ENG-11' } });
    const found = screen.getAllByRole('option').map((o) => o.textContent);
    fireEvent.keyDown(field, { key: 'Enter' });
    const line = document.getElementById('dlg-base-line')!.textContent;
    const said = document.getElementById('dlg-said')!.textContent;
    await waitFor(() => expect((document.getElementById('dlg-yes') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true });

    expect(missing).toEqual(['No hay ninguna rama no-existe en tienda.', true]);
    expect(found).toEqual(['ronin/eng-11-totalENG-11 · #41 Suma el envío']);
    expect(line).toBe('ENG-11 · #41 Suma el envío');
    expect(said).toContain('Parte de ronin/eng-11-total y abre su pull request contra ella. Cuando ronin/eng-11-total llegue a main');
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual(['/api/items/tienda%2FENG-12/actions', { action: 'assign', base: 'ronin/eng-11-total', seen: SEEN }]);
  });

  it('delegates it with another level or another model of its agents, and says what that runs with (#1137)', async () => {
    // Arrange
    runChoices = {
      level: 'balanced',
      agents: [
        {
          id: '7',
          integration: 'claude',
          account: 'acme',
          default: true,
          levels: { fast: { model: 'haiku' }, balanced: { model: 'sonnet', effort: 'medium' }, advanced: { model: 'opus', effort: 'high' }, ultra: null },
          others: [{ value: 'claude-opus-8', name: 'Opus 8' }],
        },
        {
          id: '9',
          integration: 'codex',
          account: 'equipo',
          default: false,
          levels: { fast: null, balanced: null, advanced: { model: 'gpt-9-luna', effort: 'high' }, ultra: { model: 'gpt-9-luna', effort: 'xhigh' } },
          others: [],
        },
      ],
    };
    const assign = inMenu({ id: 'assign' as const, label: 'Delegar', command: 'delegar', help: 'Lo toma enseguida.', primary: true, preview: '' });
    const pending = detail({
      ref: { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' } },
      issue: undefined,
      pr: undefined,
      work: { tracker: 'Linear', key: 'ENG-12', title: 'El PDF', body: '', url: '', status: 'open', stateName: 'Todo', comments: [] },
      actions: [assign],
    } as Partial<ItemDetail>);
    show({
      item: { id: 'tienda/ENG-12', number: undefined, key: 'ENG-12', title: 'El PDF', status: 'open', listed: false, pr: undefined },
      detail: pending,
      doc: 'issue',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegar' }));
    await waitFor(() => expect(document.getElementById('dlg-base-line')!.textContent).toBe('La rama principal'));
    const select = (await screen.findByLabelText('Modelo')) as HTMLSelectElement;
    const line = () => document.getElementById('dlg-run-line')!.textContent;
    const first = [select.options[0].textContent, line()];

    // Act
    fireEvent.change(select, { target: { value: '9|ultra' } });
    const ultra = line();
    fireEvent.change(select, { target: { value: '7*claude-opus-8' } });
    const other = line();
    fireEvent.change(select, { target: { value: '9|advanced' } });
    await waitFor(() => expect((document.getElementById('dlg-yes') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true });

    // Assert
    expect(first).toEqual(['Por defecto: Equilibrado · Claude', 'sonnet · medium']);
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Claude', 'Codex', 'Otros modelos de Claude']);
    expect(ultra).toBe('gpt-9-luna · xhigh · gasta mucha cuota');
    expect(other).toBe('claude-opus-8, fuera de los niveles, con el esfuerzo del modelo');
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0][1]).toEqual({ action: 'assign', run: { agent: '9', level: 'advanced' }, seen: SEEN });
  });

  describe("the head's buttons, from the item's list (#1081)", () => {
    const listed = (ids: Array<Parameters<typeof headAction>[0]>) => ({
      detail: { ...person, pr: { ...person.pr!, isDraft: false }, actions: ids.map((id) => headAction(id)) },
    });
    const head = () => [...document.querySelectorAll('.head .hbtns button')].map((b) => b.textContent);

    it("decides a PR a person opened the same as one of ronin's, each button with the list's label", () => {
      show(listed(['approve', 'request-changes', 'merge', 'close-pr']));

      expect(head()).toEqual(['Aprobar A', 'Acciones M ▾']);
      expect(screen.queryByRole('button', { name: /Terminar revisión/ })).toBeNull();
    });

    it('draws only what the list offers: without its approval or its merge, neither button', () => {
      show(listed(['close-pr']));

      expect(head()).toEqual([]);
      fireEvent.keyDown(document, { key: 'a' });
      expect(document.querySelector('.drop')).toBeNull();
    });

    it("doesn't repeat the head's in the Acciones menu", () => {
      const { detail: read } = listed(['approve', 'close-pr']);
      show({ detail: { ...read, actions: [...actions, ...read.actions] }, doc: 'pr' });

      fireEvent.keyDown(document, { key: 'm' });

      expect([...document.querySelectorAll('[data-action]')].map((b) => b.getAttribute('data-action'))).toEqual(['approve', 'preview']);
      expect(head()).toContain('Aprobar A');
    });

    const toDraft = () => {
      fireEvent.click(document.querySelector('.head button.ghs')!);
      fireEvent.click(screen.getByRole('menuitem', { name: /Volver a borrador/ }));
    };
    const chip = () => document.querySelector('.head button.ghs')!.textContent;

    it('goes back to a draft at once, without a dialog (#1198)', async () => {
      const { shell } = show(listed(['to-draft', 'close-pr']));

      toDraft();

      expect(chip()).toContain('Borrador ▾');
      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Volvió a borrador.', expect.anything()));
      expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/decision', { decision: 'draft' }]);
    });

    it('is as it was when it could not go back to a draft, and says why (#1198)', async () => {
      const { shell } = show(listed(['to-draft', 'close-pr']));
      failNext = 'El pull request ya no está abierto.';
      failStatus = 409;

      toDraft();

      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('No volvió a borrador: El pull request ya no está abierto.'));
      await waitFor(() => expect(chip()).toContain('Abierto ▾'));
    });

    it('opens the review on Pedir cambios, with that chosen', () => {
      show(listed(['request-changes', 'close-pr']), { data: { pr: 42, author: 'beto-dev', headSha: 'abc', files: [], threads: [] }, viewed: [], review: null });

      fireEvent.click(screen.getByRole('button', { name: 'Pedir cambios' }));

      expect((screen.getByRole('radio', { name: /Pedir cambios/ }) as HTMLInputElement).checked).toBe(true);
    });

    it('merges once confirmed, with the commit the person has on screen', async () => {
      const { shell } = show(listed(['merge', 'close-pr']), {
        data: { pr: 42, author: 'beto-dev', headSha: 'abc1234def', files: [], threads: [] },
        viewed: [],
        review: null,
      });

      fireEvent.click(screen.getByRole('button', { name: 'Mergear' }));
      const dialog = screen.getByRole('dialog', { name: 'Mergear el pull request' });
      expect(posted).toHaveLength(0);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Mergear' }));

      await waitFor(() => expect(posted).toHaveLength(1));
      expect(dialog.textContent).toContain('abc1234');
      expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2341/decision', { decision: 'merge', headSha: 'abc1234def' }]);
      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Mergeaste el pull request.', expect.anything()));
    });

    it("says why a merge wasn't done, with the server's reason", async () => {
      const why = 'El pull request tiene commits nuevos. Revísalos antes de mergear.';
      const { shell } = show(listed(['merge', 'close-pr']), {
        data: { pr: 42, author: 'beto-dev', headSha: 'abc', files: [], threads: [] },
        viewed: [],
        review: null,
      });
      failNext = why;
      failStatus = 409;

      fireEvent.click(screen.getByRole('button', { name: 'Mergear' }));
      fireEvent.keyDown(document, { key: 'Enter' });

      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith(`No se mergeó: ${why}`));
      expect(screen.getByRole('dialog', { name: 'Mergear el pull request' }).textContent).toContain(`No se pudo: ${why}`);
    });
  });

  it('sends a review from the head, approving with its summary', async () => {
    const files: FilesRead = {
      data: { pr: 42, author: 'beto-dev', headSha: 'abc', files: [], threads: [] },
      viewed: [],
      review: {
        id: 'R1',
        threads: [
          {
            id: 'PT1',
            path: 'a/b.ts',
            subject: 'line',
            side: 'RIGHT',
            line: 3,
            startLine: null,
            originalLine: 3,
            isNew: true,
            comments: [{ id: 'N1', body: 'Esto sobra.', createdAt: '2026-10-21T14:00:00Z' }],
          },
        ],
      },
    };
    const { container } = show({ detail: person }, files);
    fireEvent.click(screen.getByRole('button', { name: /Terminar revisión/ }));
    fireEvent.click(screen.getByRole('radio', { name: /Aprobar/ }));
    fireEvent.change(document.getElementById('rsum')!, { target: { value: 'Bien.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mandar revisión' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    // A draft (the review panel's PR, #452): approving it doesn't merge it.
    expect(posted[0]).toEqual([
      '/api/items/acme%2Ftienda%2341/files/actions',
      { action: 'submit', event: 'APPROVE', text: 'Bien.', commitId: 'abc', fixComments: false, autoMerge: false },
    ]);
    // The PR shows approved at once.
    await waitFor(() => expect(container.querySelector('.state')?.textContent).toContain('aprobado'));
  });

  it('says the run going on in the head, which opens it live, and the last one if it failed (#518)', () => {
    vi.stubGlobal(
      'EventSource',
      class {
        close() {}
        addEventListener() {}
      },
    );
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const live = {
      runId: 'r1',
      repo: 'acme/tienda',
      taskType: 'fix-issue',
      label: '',
      account: 'a',
      worktree: '/w',
      startedAt: '2026-10-21T14:50:00Z',
      state: 'running' as const,
      steps: 3,
    };
    const failed = {
      ...live,
      runId: 'r0',
      taskType: 'internal-review',
      state: 'error' as const,
      endedAt: '2026-10-21T14:55:00Z',
      error: 'el modelo no respondió',
    };
    const { container } = show({
      item: { status: 'running' },
      runs: [live],
      run: { runId: 'r1', summary: live, lines: [{ type: 'text', text: 'Busco el total.' }] },
    });

    expect(container.querySelector('.activity')).toBeNull();
    expect(container.querySelector('.head .run-l')?.textContent).toMatch(/^corriendo Resolver issue/);
    fireEvent.click(container.querySelector('.head .run-l')!);
    expect(container.querySelector('.tx')?.textContent).toContain('Busco el total.');
    cleanup();
    resetShell();

    const { container: after } = show({ runs: [failed] });

    expect(after.querySelector('.head .run-l.crit')?.textContent).toBe('Review internafalló');
    expect(after.querySelector('.head .run-l.crit')?.getAttribute('title')).toBe('el modelo no respondió');
  });

  it('puts what was asked of ronin in the history, under its run with what ronin answered, or on a row of its own (#518)', () => {
    const done = {
      runId: 'r1',
      repo: 'acme/tienda',
      taskType: 'fix-comments',
      label: '',
      account: 'a',
      worktree: '/w',
      startedAt: '2026-10-21T14:50:00Z',
      endedAt: '2026-10-21T14:51:00Z',
      state: 'ok' as const,
      steps: 3,
    };
    const shown = itemRead({ runs: [done] });
    const at = '2026-10-21T14:49:00Z';
    const adjust = {
      id: '7',
      repo: 'acme/tienda',
      number: 42,
      kind: 'adjust',
      args: { text: 'Agregar un test' },
      requestedBy: 'ana-dev',
      status: 'done',
      messages: [{ text: '✅ Agregué el test', createdAt: at }],
      runId: 'r1',
      runIds: ['r1'],
      error: null,
      createdAt: at,
      startedAt: at,
      finishedAt: at,
    };
    const autoMerge = {
      ...adjust,
      id: '8',
      kind: 'auto-merge-on',
      args: {},
      messages: [{ text: 'Le puse el auto-merge.', createdAt: at }],
      runId: null,
      createdAt: '2026-10-21T14:30:00Z',
    };
    const { container } = showPage(<Item id={shown.id} />, {
      shell: testShell(),
      snap: shown.snap,
      data: [...shown.data, [commandsKey(shown.id), [adjust, autoMerge]]],
    });

    fireEvent.click(screen.getByRole('tab', { name: /^Corridas/ }));

    const rows = [...container.querySelectorAll('.hist > section > ol > li')];
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.hrow')?.textContent).toContain('Aplicar comentarios');
    // Under its run, without its name again: the run says it.
    expect(rows[0].querySelector('.cmd .cmd-top')?.textContent).toMatch(/^listo · pedido por ana-dev · hace \d+d$/);
    expect(rows[0].querySelector('.cmd .cmd-say')?.textContent).toContain('Agregué el test');
    expect(rows[1].querySelector('.cmd .cmd-top')?.textContent).toContain('Auto-merge en #42');
  });

  it('spins once for a run going on, on the page and in the history (#519)', () => {
    vi.stubGlobal(
      'EventSource',
      class {
        close() {}
        addEventListener() {}
      },
    );
    const live = {
      runId: 'r1',
      repo: 'acme/tienda',
      taskType: 'fix-comments',
      label: '',
      account: 'a',
      worktree: '/w',
      startedAt: '2026-10-21T14:50:00Z',
      state: 'running' as const,
      steps: 3,
    };
    const shown = itemRead({ item: { status: 'running' }, runs: [live], run: { runId: 'r1', summary: live, lines: [] } });
    const adjust = {
      id: '7',
      repo: 'acme/tienda',
      number: 42,
      kind: 'adjust',
      args: { text: 'Agregar un test' },
      requestedBy: 'ana-dev',
      status: 'running',
      messages: [],
      runId: 'r1',
      runIds: ['r1'],
      error: null,
      createdAt: '2026-10-21T14:49:00Z',
      startedAt: '2026-10-21T14:49:30Z',
      finishedAt: null,
    };
    const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), [adjust]]] });

    expect(container.querySelectorAll('.dot.live')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: /^Corridas/ }));

    // The head's chip spins; the request under its run has no dot of its own.
    expect(container.querySelectorAll('.dot.live')).toHaveLength(1);
    expect(container.querySelector('.hist .cmd .dot')).toBeNull();
  });

  describe('the preview, in its chip of the head (#518, #1082)', () => {
    const up = {
      prNumber: 42,
      appName: 'tienda',
      url: 'https://runner.ejemplo.ts.net:20031',
      sha: 'a41c9e2f0',
      startedAt: '2026-10-21T14:35:00Z',
      expiresAt: '2026-10-21T18:35:00Z',
    };
    const preview = {
      prNumber: 42,
      users: [{ role: 'Administrador', username: 'admin@ejemplo.test', password: 'clave-de-prueba' }],
      data: { preparado: ['Un pedido de cada estado'], noPreparado: ['Pedidos en otra zona horaria'] },
      args: 'con un pedido vencido',
    };

    it('is a chip whose name opens the app while the PR has a preview, with no tab; none without one', () => {
      const { container } = show({ item: { preview: up }, detail: detail({ preview }) });
      const chip = container.querySelector('#pvchip .chip');
      const tabs = [...container.querySelectorAll('.doctab')].map((t) => t.firstChild?.textContent);
      cleanup();
      resetShell();

      const { container: none } = show();

      expect(chip?.querySelector('a')?.textContent).toBe('preview lista ↗');
      expect(chip?.querySelector('a')?.getAttribute('href')).toBe(up.url);
      expect(tabs).toEqual(['Pull request #42', 'Issue', 'Archivos', 'Corridas']);
      expect(none.querySelector('#pvchip')).toBeNull();
    });

    it('opens under ▾ with Bajar and Abrir, for who can act', () => {
      const stop = { ...actions[0], id: 'preview-stop' as const, label: 'Bajar la preview', command: 'preview-stop' };
      const { container } = show({ item: { preview: up }, detail: detail({ preview, actions: [...actions, stop] }) });

      openPreview(container);

      const panel = container.querySelector('.pvpop')!;
      expect(within(panel as HTMLElement).getByRole('button', { name: 'Bajar' })).toBeTruthy();
      expect(
        within(panel as HTMLElement)
          .getByRole('link', { name: 'Abrir' })
          .getAttribute('href'),
      ).toBe(up.url);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(container.querySelector('.pvpop')).toBeNull();
    });

    it('shows its URL, who to log in as with the password hidden, and what was prepared', () => {
      const { container } = show({ item: { preview: up }, detail: detail({ preview }) });

      openPreview(container);

      expect(container.querySelector('.pvt .chip')?.textContent).toBe('lista');
      expect(container.querySelector('.pvt a.url')?.getAttribute('href')).toBe(up.url);
      expect(container.querySelector('.pvt-users li .role')?.textContent).toBe('Administrador');
      expect(container.querySelector('.pvt-users li .masked')?.textContent).toBe('••••••••');
      fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseñas' }));
      expect(container.querySelector('.pvt-users li')?.textContent).toContain('clave-de-prueba');
      expect(container.querySelector('.pvt-data')?.textContent).toContain('«con un pedido vencido»');
      expect([...container.querySelectorAll('.pvt-data li')].map((li) => li.textContent)).toEqual(['Un pedido de cada estado', 'Pedidos en otra zona horaria']);
    });

    it('says how it comes up, with its run live, while ronin brings it up', () => {
      vi.stubGlobal(
        'EventSource',
        class {
          close() {}
          addEventListener() {}
        },
      );
      const run = {
        runId: 'r9',
        repo: 'acme/tienda',
        taskType: 'preview',
        group: 'preview:acme/tienda#42',
        label: '',
        account: 'a',
        worktree: '/w',
        startedAt: new Date(NOW).toISOString(),
        state: 'running' as const,
        steps: 1,
      };
      const going = {
        id: '9',
        repo: 'acme/tienda',
        number: 42,
        kind: 'preview',
        args: {},
        requestedBy: 'ana-dev',
        status: 'running',
        messages: [],
        runId: 'r9',
        runIds: ['r9'],
        error: null,
        createdAt: new Date(NOW).toISOString(),
        startedAt: new Date(NOW).toISOString(),
        finishedAt: null,
      };
      const shown = itemRead({ detail: detail({ actions }), runs: [run], run: { runId: 'r9', summary: run, lines: [] } });
      const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), [going]]] });

      openPreview(container);

      expect(container.querySelector('#pvchip .chip .dot.live')).not.toBeNull();
      expect(container.querySelector('.pvt-note')?.textContent).toContain('Levantando la aplicación');
      expect(screen.getByRole('button', { name: 'Ver en vivo →' })).toBeTruthy();
    });

    describe('while it takes several runs', () => {
      const at = new Date(NOW).toISOString();
      const step = (runId: string, taskType: string, state: 'running' | 'ok') => ({
        runId,
        repo: 'acme/tienda',
        prNumber: 42,
        taskType,
        label: '',
        account: 'a',
        worktree: '/w',
        startedAt: at,
        state,
        steps: 1,
      });
      const going = {
        id: '9',
        repo: 'acme/tienda',
        number: 42,
        kind: 'preview',
        args: {},
        requestedBy: 'ana-dev',
        status: 'running',
        messages: [],
        runId: 'r1',
        runIds: ['r1', 'r2'],
        error: null,
        createdAt: at,
        startedAt: at,
        finishedAt: null,
      };
      const showTwoRuns = (last: 'running' | 'ok') => {
        const runs = [step('r3', 'review-pr', 'ok'), step('r2', 'prepare-preview-data', last), step('r1', 'preview-app-manifest', 'ok')];
        const shown = itemRead({ detail: detail({ actions }), runs });
        const page = showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: [...shown.data, [commandsKey(shown.id), [going]]] });
        openPreview(page.container);

        return { id: shown.id, ...page };
      };

      it('opens the one going on, not the first that answered it', () => {
        const live = showTwoRuns('running');

        fireEvent.click(screen.getByRole('button', { name: 'Ver en vivo →' }));

        expect(S.runIdx[live.id]).toBe(1);
      });

      it('does not say «en vivo» between one and the next', () => {
        showTwoRuns('ok');

        expect(screen.queryByRole('button', { name: 'Ver en vivo →' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Ver transcripción →' })).toBeTruthy();
      });
    });

    it('says what ronin answered when it could not bring it up, and offers it again', () => {
      const at = new Date(NOW - 10 * 60e3).toISOString();
      const failed = {
        id: '9',
        repo: 'acme/tienda',
        number: 42,
        kind: 'preview',
        args: {},
        requestedBy: 'ana-dev',
        status: 'failed',
        messages: [{ text: '❌ No pude levantar la app: falló la migración', createdAt: at }],
        runId: null,
        runIds: [],
        error: null,
        createdAt: at,
        startedAt: at,
        finishedAt: at,
      };
      vi.setSystemTime(NOW);
      const shown = itemRead({ detail: detail({ actions }) });
      const { container } = showPage(<Item id={shown.id} />, {
        shell: testShell(),
        snap: shown.snap,
        data: [...shown.data, [commandsKey(shown.id), [failed]]],
      });

      expect(container.querySelector('#pvchip .chip.crit')?.textContent).toBe('la preview no levantó ▾');
      openPreview(container);
      expect(container.querySelector('.pvt .chip')?.textContent).toBe('no se pudo');
      expect(container.querySelector('.pvt-err')?.textContent).toContain('falló la migración');
      expect(screen.getByRole('button', { name: 'Levantar la preview' })).toBeTruthy();
      vi.useRealTimers();
    });
  });

  it("says which slice a slice's PR is, and goes back to its issue", () => {
    const shown = itemRead({
      item: { id: 'acme/tienda#43', number: 43, kind: 'pr', title: 'Columnas', pr: undefined },
      detail: detail({ ref: { kind: 'pr', number: 43, issue: 41 } as ItemDetail['ref'] }),
    });
    const spec = item({
      slices: [
        { index: 0, title: 'Columnas', prNumber: 43, status: 'merged' },
        { index: 1, title: 'Endpoint', prNumber: 42, status: 'open' },
      ] as SnapshotItem['slices'],
    });
    const snapshot = { ...shown.snap, items: [...shown.snap.items, spec] } as typeof shown.snap;
    snap = snapshot;
    const shell = testShell();
    const { container } = showPage(<Item id={shown.id} />, { shell, snap: snapshot, data: shown.data });
    // In the crumb (#1231): its spec, which opens it, and which part it is.
    const crumb = container.querySelector('.head .crumb')!;
    const up = crumb.querySelector('.crumb-l')!;
    expect(up.textContent).toBe(spec.title);
    expect(crumb.textContent).toContain('› Parte 1 de 2');
    fireEvent.click(up);
    expect(shell.openItem).toHaveBeenCalledWith('acme/tienda#41');
  });

  it("doesn't say which slice it is on the PR of an issue's only one", () => {
    const shown = itemRead({
      item: { id: 'acme/tienda#43', number: 43, kind: 'pr', title: 'Columnas', pr: undefined },
      detail: detail({ ref: { kind: 'pr', number: 43, issue: 41 } as ItemDetail['ref'] }),
    });
    const spec = item({ slices: [{ index: 0, title: 'Columnas', prNumber: 43, status: 'open' }] as SnapshotItem['slices'] });
    const snapshot = { ...shown.snap, items: [...shown.snap.items, spec] } as typeof shown.snap;
    snap = snapshot;

    const { container } = showPage(<Item id={shown.id} />, { shell: testShell(), snap: snapshot, data: shown.data });

    expect(container.querySelector('.head .state')?.textContent).not.toContain('slice');
  });

  it("says on a slice's PR that ronin implements the next one, and opens its issue", () => {
    const shown = itemRead({
      item: { id: 'acme/tienda#43', number: 43, kind: 'pr', title: 'Columnas', pr: undefined },
      detail: detail({ ref: { kind: 'pr', number: 43, issue: 41 } as ItemDetail['ref'] }),
    });
    const spec = item({
      status: 'running',
      lastRun: { runId: 'r1', taskType: 'implement-slice', state: 'running', sliceIndex: 1, startedAt: new Date(NOW).toISOString() },
      slices: [
        { index: 0, title: 'Columnas', prNumber: 43, status: 'open' },
        { index: 1, title: 'Endpoint', prNumber: null, status: 'pending' },
      ],
    } as Partial<SnapshotItem>);
    const snapshot = { ...shown.snap, items: [...shown.snap.items, spec] } as typeof shown.snap;
    snap = snapshot;
    const shell = testShell();

    const { container } = showPage(<Item id={shown.id} />, { shell, snap: snapshot, data: shown.data });
    const chip = container.querySelector('.head .chip.run')!;
    fireEvent.click(chip);

    expect(chip.textContent).toBe('En curso: parte 2');
    expect(shell.openItem).toHaveBeenCalledWith('acme/tienda#41');
  });

  // Many runs (#363): the last three on the transcript's row, all of them in
  // the history.
  const many = () => {
    const at = (min: number) => new Date(NOW - min * 60e3).toISOString();
    const run = (i: number, over: Partial<ItemRun> = {}) =>
      ({
        runId: `r${i}`,
        repo: 'acme/tienda',
        taskType: 'review-pr',
        label: '',
        account: 'a',
        worktree: '/w',
        startedAt: at(i * 60),
        endedAt: at(i * 60 - 5),
        state: 'ok',
        steps: 4,
        durationMs: 300_000,
        ...over,
      }) as ItemRun;
    return [
      run(0),
      run(1, { taskType: 'fix-comments', state: 'error', error: 'falló' }),
      run(2),
      run(3),
      run(4),
      run(5, { group: 'preview:41', taskType: 'preview' }),
      run(6, { group: 'preview:41', taskType: 'preview-data' }),
    ];
  };

  it("shows all the runs in the history, and the last three on the transcript's row", () => {
    vi.setSystemTime(NOW);
    const { container } = show({ runs: many() });
    fireEvent.click(screen.getByRole('tab', { name: /^Corridas/ }));
    const rows = [...container.querySelectorAll('.hist > section > ol > li')];
    expect(rows).toHaveLength(6);
    expect(container.querySelector('.hist .htot')?.textContent).toBe('6 corridas · 1 falló · 35 min');
    // The group is one row, its steps unfold under it.
    fireEvent.click(screen.getByRole('button', { name: /2 pasos/ }));
    expect(rows[5].querySelectorAll(':scope > ol .hrow')).toHaveLength(2);
    // An old one opens its transcript, shown after the last three.
    fireEvent.click(rows[4].querySelector('.hrow')!);
    const pills = [...container.querySelectorAll('.runs .pill:not(.back-ficha)')];
    expect(pills.map((p) => p.getAttribute('aria-pressed'))).toEqual([null, 'false', 'false', 'false', 'true']);
    expect(pills[0].textContent).toBe('Todas las corridas6');
    vi.useRealTimers();
  });

  // #368: what's done here shows at once, as on its way, and is undone if GitHub says no.
  describe('optimistic', () => {
    const hold = () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => release();
    };

    it('shows a comment in the conversation as it is sent, with the box free', async () => {
      const release = hold();
      const { container } = show({ detail: person, doc: 'issue' });
      const box = document.getElementById('dcomment') as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: 'Va con el cliente nuevo' } });
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
      await waitFor(() => expect(posted).toHaveLength(1));
      const pending = container.querySelector('.ev.pending');
      expect(pending?.textContent).toContain('Va con el cliente nuevo');
      expect(pending?.textContent).toContain('enviando…');
      expect(box.value).toBe('');
      release();
      await waitFor(() => expect(container.querySelector('.ev.pending')?.textContent).toContain('publicado'));
    });

    it('takes a comment GitHub said no to out of the conversation, and puts its text back in the box', async () => {
      failNext = 'GitHub no respondió';
      const { container, shell } = show({ detail: person, doc: 'issue' });
      const box = document.getElementById('dcomment') as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: 'Va con el cliente nuevo' } });
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
      await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('No se pudo comentar: GitHub no respondió'));
      expect(container.querySelector('.ev.pending')).toBeNull();
      expect(box.value).toBe('Va con el cliente nuevo');
    });

    it('says an approval is on its way with the buttons held, and once done says it only in the toast', async () => {
      const release = hold();
      const { container } = show();
      fireEvent.keyDown(document, { key: 'a' });
      fireEvent.keyDown(document, { key: 'Enter' });
      await waitFor(() => expect(posted).toHaveLength(1));
      expect(container.querySelector('.decided.pending')?.textContent).toBe('Aprobando el pull request…');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect((screen.getByRole('button', { name: /^Aprobar/ }) as HTMLButtonElement).disabled).toBe(true);
      release();
      await waitFor(() => expect(container.querySelector('.decided')).toBeNull());
      expect((screen.getByRole('button', { name: /^Aprobar/ }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('brings a closing GitHub said no to back to its drop, with why', async () => {
      failNext = 'el PR tiene conflictos';
      const { container, shell } = show();
      fireEvent.keyDown(document, { key: 'x' });
      fireEvent.change(document.getElementById('dtext')!, { target: { value: 'Ya no hace falta' } });
      fireEvent.keyDown(document, { key: 'Enter', ctrlKey: true });
      await waitFor(() => expect(container.querySelector('.drop .bad')?.textContent).toBe('No se pudo: el PR tiene conflictos'));
      expect((document.getElementById('dtext') as HTMLTextAreaElement).value).toBe('Ya no hace falta');
      expect(container.querySelector('.decided')).toBeNull();
      expect(shell.toast).toHaveBeenCalledWith('No se cerró: el PR tiene conflictos');
    });

    it("closes an action's dialog at once and shows its comment as it is sent", async () => {
      const release = hold();
      const { container } = show({ detail: { ...person, actions }, doc: 'pr' });
      fireEvent.keyDown(document, { key: 'm' });
      fireEvent.keyDown(document, { key: '1' });
      fireEvent.change(document.getElementById('dlg-text')!, { target: { value: 'un pedido con envío' } });
      fireEvent.click(document.getElementById('dlg-yes')!);
      expect(document.getElementById('layer')).toBeNull();
      await waitFor(() => expect(container.querySelector('.ev.pending')?.textContent).toContain('@ronin-bot /preview tienda un pedido con envío'));
      release();
      await waitFor(() => expect(container.querySelector('.ev.pending')?.textContent).toContain('publicado'));
    });

    it('brings an action GitHub said no to back to its dialog, with its text and why', async () => {
      failNext = 'GitHub no respondió';
      const { container } = show({ detail: { ...person, actions }, doc: 'pr' });
      fireEvent.keyDown(document, { key: 'm' });
      fireEvent.keyDown(document, { key: '1' });
      fireEvent.change(document.getElementById('dlg-text')!, { target: { value: 'otra vez' } });
      fireEvent.click(document.getElementById('dlg-yes')!);
      await waitFor(() => expect(document.getElementById('dlg-err')?.textContent).toBe('No se pudo: GitHub no respondió'));
      expect((document.getElementById('dlg-text') as HTMLTextAreaElement).value).toBe('otra vez');
      expect(container.querySelector('.ev.pending')).toBeNull();
    });
  });
});
