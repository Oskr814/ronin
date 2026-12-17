// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { Item } from '../Item.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { wordsOf } from '@apps/dashboard/src/lib/words.js';
import { threadIssue } from './model.js';
import { detail, doc, itemRead } from '../test-view.js';

// Archivos of a person's PR, on what the shell read of it, and a server that answers with invented files: what's sent when
// commenting, replying, resolving, marking as viewed and finishing the review.

const at = '2026-10-21T14:00:00Z';
const files = {
  pr: 50,
  author: 'beto-dev',
  headSha: 'def5678',
  files: [
    {
      path: 'web/src/Lista.tsx',
      status: 'modified',
      additions: 2,
      deletions: 1,
      patch: '@@ -1,3 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n const d = 5;',
    },
    { path: 'web/src/orden.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+export const orden = 1;' },
  ],
  threads: [
    {
      id: 'T1',
      path: 'web/src/Lista.tsx',
      subject: 'line',
      side: 'RIGHT',
      line: 3,
      startLine: null,
      originalLine: 3,
      isResolved: false,
      isOutdated: false,
      url: 'https://github.com/acme/tienda/pull/50#discussion_r1',
      comments: [{ id: 'C11', author: 'ana-dev', body: '¿Por qué 4?', createdAt: at, url: 'https://github.com/acme/tienda/pull/50#discussion_r1' }],
    },
  ],
};
let mine: { viewed: string[]; review: unknown } = { viewed: [], review: null };
let posted: Array<[string, unknown]> = [];
let deleted: string[] = [];
let clicks: Array<{ what: string; ms: number }> = [];
let asked: string[] = [];
// A write held until it's let go, and one GitHub says no to (#368).
let gate: Promise<void> | null = null;
let failNext: string | null = null;
// What ronin presented of the PR (#479), if anything.
let presentation: unknown = null;
// What was asked of the PR's companion, and the changes it made (#898).
let questions: unknown[] = [];
let changes: unknown[] = [];
// The PR's commits, and the unsent ones (#946): one, without a menu, unless a test says.
const ONE_COMMIT = { commits: [{ sha: 'a'.repeat(40), subject: 'Ordenar la lista', author: 'beto-dev', date: at }], unsent: [], more: false };
let commits: unknown = ONE_COMMIT;
const COMMIT_FILES: Record<string, unknown[]> = {};
beforeEach(() => {
  commits = ONE_COMMIT;
  presentation = null;
  gate = null;
  failNext = null;
  posted = [];
  deleted = [];
  clicks = [];
  asked = [];
  questions = [];
  changes = [];
  mine = { viewed: [], review: null };
  // A desk's window: diffs can go side by side.
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (url.endsWith('/files/mine')) return json(mine);
      if (url.endsWith('/files/visit')) return json({ since: null, unviewed: [] });
      if (url.endsWith('/commits')) return json(commits);
      if (url.includes('/commits/files')) return json({ files: COMMIT_FILES[new URL(url, 'http://x').searchParams.get('ref') ?? ''] ?? [] });
      // The PR's companion (#898): Archivos says it's open, and what was asked of it.
      if (url.endsWith('/files/watch')) return json({ ok: true });
      if (url.endsWith('/changes') && (!init?.method || init.method === 'GET')) return json({ changes, actions: [], owner: null, kept: null });
      if (url.endsWith('/files/questions') && (!init?.method || init.method === 'GET')) return json({ questions });
      // A change made from what ronin offered in a thread: done at once here.
      if (url.endsWith('/changes') && init?.method === 'POST') {
        const asked = JSON.parse(String(init.body ?? 'null')) as { questionId?: string };
        posted.push([url, asked]);
        if (asked.questionId)
          changes = [
            {
              id: '9',
              questionId: asked.questionId,
              status: 'done',
              commitSha: 'c0ffee1234',
              subject: 'Poner 5',
              request: 'Poner 5',
              askedBy: 'carla-dev',
              askedAt: at,
              files: [],
            },
          ];
        return json({ change: {} });
      }
      if (url.endsWith('/files/questions')) {
        const q = JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown>;
        posted.push([url, q]);
        return json({ question: { id: '7', ...q, answer: null, status: 'pending', error: null, askedBy: 'carla-dev', askedAt: at } });
      }
      if (init?.method === 'DELETE') {
        deleted.push(url);
        return json({});
      }
      if (url.endsWith('/resolve')) {
        const body = JSON.parse(String(init?.body ?? 'null')) as { resolved: boolean };
        posted.push([url, body]);
        return json({ resolvedBy: body.resolved ? 'carla-dev' : null });
      }
      // The whole file at the head, for "show more lines".
      if (url.includes('/files/content')) return json({ sha: 'def5678', text: WHOLE[new URL(url, 'http://x').searchParams.get('path') ?? ''] ?? '' });
      if (url.endsWith('/files/presentation') && (!init?.method || init.method === 'GET')) return json({ headSha: 'def5678', presentation });
      if (url.endsWith('/files/presentation')) {
        posted.push([url, JSON.parse(String(init?.body ?? 'null'))]);
        return json({ presentation: { ...PRESENTED, status: 'pending', data: null } });
      }
      if (url.endsWith('/files')) return json(files);
      if (!init?.method || init.method === 'GET') {
        asked.push(url);
        return json(url.endsWith('/detail') ? PR : url === '/api/snapshot' ? shown.snap : {});
      }
      // The time of a click (#368), apart from what the page writes.
      if (url === '/api/timings') {
        clicks.push(JSON.parse(String(init?.body ?? 'null')) as { what: string; ms: number });
        return json({});
      }
      posted.push([url, JSON.parse(String(init?.body ?? 'null'))]);
      if (gate) await gate;
      if (failNext) {
        const error = failNext;
        failNext = null;
        return new Response(JSON.stringify({ error }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
      return json({ url: 'https://github.com/acme/tienda/pull/50#discussion_r2' });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

// The files at the PR's head, with lines past what the diff shows.
const WHOLE: Record<string, string> = {
  'web/src/Lista.tsx': 'const a = 1;\nconst b = 3;\nconst c = 4;\nconst d = 5;\nconst e = 6;\nconst f = 7;\n',
  'web/src/total.ts': 'const t = 1;\nconst u = 2;\n',
};

// A person's PR, without an issue, on its Archivos tab; carla-dev looks.
const PR = detail({
  ref: { kind: 'pr', number: 50 },
  issue: undefined,
  pr: doc({
    number: 50,
    title: 'Ordenar la lista',
    author: 'beto-dev',
    url: 'https://github.com/acme/tienda/pull/50',
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'orden',
    isDraft: true,
    reviewDecision: '',
    decisions: [],
  }),
  // Its threads, resolved from Archivos: the item's list offers it (#1081).
  actions: [{ id: 'resolve-thread', label: 'Resolver conversación', command: 'resolver', help: '', target: 50, preview: '', place: 'thread', confirm: false }],
});
const person = () => itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: PR, doc: 'files', me: 'carla-dev' });
let shown: ReturnType<typeof person>;
function show(read: ReturnType<typeof person>) {
  shown = read;
  return showPage(<Item id={read.id} />, { snap: read.snap, data: read.data }).shell;
}
const FILES = '/api/items/acme%2Ftienda%2350/files/actions';

// The light presentation (#898, part 3): the list by category, the new file folded as trivial.
const PRESENTED = {
  repo: 'acme/tienda',
  pr: 50,
  headSha: 'def5678',
  status: 'ready',
  source: 'reading',
  error: null,
  requestedBy: 'carla-dev',
  requestedAt: at,
  finishedAt: at,
  data: {
    summary: ['Ordena la lista por fecha.'],
    files: [
      { path: 'web/src/Lista.tsx', category: 'ui', summary: 'La lista lo usa.', trivial: false, additions: 2, deletions: 1 },
      { path: 'web/src/orden.ts', category: 'logic', summary: '', trivial: true, additions: 1, deletions: 0 },
    ],
    findings: [{ path: 'web/src/Lista.tsx', from: 2, to: 3, kind: 'risk', title: 'Sin fecha', text: 'Un pedido sin fecha queda al final.' }],
    questions: [{ question: '¿Por qué 4?', path: 'web/src/Lista.tsx', from: 3, to: 3 }],
    dropped: [],
  },
};

describe('Archivos, its tree (#1077)', () => {
  const shownTree = () => document.getElementById('doc')!.classList.contains('with-tree');

  it('starts hidden, and the button shows it and hides it', async () => {
    // Arrange
    show(person());
    // The file's first render loads the page's parts: more than the usual second on a busy machine.
    const open = await screen.findByRole('button', { name: 'Mostrar los archivos' }, { timeout: 4000 });
    const atFirst = shownTree();

    // Act
    fireEvent.click(open);
    const opened = shownTree();
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar los archivos' }));

    // Assert
    expect([atFirst, opened, shownTree()]).toEqual([false, true, false]);
    expect(open.getAttribute('data-tip')).toBe('Mostrar los archivos \\');
    expect(document.querySelector('.ftool')!.firstElementChild).toBe(open);
  });

  it('opens with the key \\, not while something is written, and choosing a file leaves it open', async () => {
    // Arrange
    show(person());
    await screen.findByText('0 / 2 vistos');
    const filter = screen.getByRole('searchbox', { name: 'Filtrar archivos' });

    // Act
    filter.focus();
    fireEvent.keyDown(filter, { key: '\\' });
    const writing = shownTree();
    filter.blur();
    fireEvent.keyDown(document.body, { key: '\\' });
    fireEvent.click(document.querySelector('.ffile[data-path="web/src/orden.ts"]')!);

    // Assert
    expect(writing).toBe(false);
    expect(shownTree()).toBe(true);
  });

  it('on a phone, where it covers the diffs, closes when a file is chosen', async () => {
    // Arrange
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    show(person());
    fireEvent.click(await screen.findByRole('button', { name: 'Mostrar los archivos' }));

    // Act
    fireEvent.click(document.querySelector('.ffile[data-path="web/src/orden.ts"]')!);

    // Assert
    expect(shownTree()).toBe(false);
  });
});

describe('Archivos', () => {
  it('comments a range of lines at once, with a suggestion', async () => {
    show(person());
    await screen.findByText('0 / 2 vistos');
    // The new side's lines 2 and 3 (b = 3, c = 4): clicked, then Shift+clicked.
    const added = document.querySelectorAll('.fcard')[0].querySelectorAll('tr.ln.add td.fl');
    fireEvent.click(added[0]);
    fireEvent.click(added[1], { shiftKey: true });
    const box = document.getElementById('fcbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Mejor así:' } });
    fireEvent.click(screen.getByRole('button', { name: /Sugerir cambio/ }));
    expect((document.getElementById('fcbox') as HTMLTextAreaElement).value).toBe('Mejor así:\n\n```suggestion\nconst b = 3;\nconst c = 4;\n```\n');
    fireEvent.click(screen.getByRole('button', { name: 'Comentar ya' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      FILES,
      {
        action: 'comment',
        path: 'web/src/Lista.tsx',
        commitId: 'def5678',
        subject: 'line',
        text: 'Mejor así:\n\n```suggestion\nconst b = 3;\nconst c = 4;\n```\n',
        side: 'RIGHT',
        line: 3,
        startLine: 2,
      },
    ]);
    await waitFor(() => expect(document.getElementById('fcbox')).toBeNull());
  });

  it('asks ronin for a change on a range of lines, straight to it (#491)', async () => {
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    const shell = show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));
    await screen.findByText('0 / 2 vistos');
    const added = document.querySelectorAll('.fcard')[0].querySelectorAll('tr.ln.add td.fl');

    fireEvent.click(added[0]);
    fireEvent.click(added[1], { shiftKey: true });
    fireEvent.change(document.getElementById('fcbox')!, { target: { value: 'Que c sea 5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pedírselo a ronin' }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      '/api/items/acme%2Ftienda%2350/decision',
      { decision: 'adjust-line', text: 'Que c sea 5', path: 'web/src/Lista.tsx', subject: 'line', side: 'RIGHT', line: 3, startLine: 2 },
    ]);
    await waitFor(() => expect(document.getElementById('fcbox')).toBeNull());
    expect(shell.toast).toHaveBeenCalled();
  });

  // #898, part 6: a change goes to the companion too, made in the workshop and not pushed.
  it('asks the companion for a change on the lines selected in Código, right away', async () => {
    // Arrange
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    const shell = show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));
    await screen.findByText('0 / 2 vistos');
    const line = document.querySelector('.fcard tr[data-k="n3"] td.c')!;
    const range = document.createRange();
    range.selectNodeContents(line);
    range.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    // Act
    fireEvent.mouseUp(line);
    fireEvent.click(screen.getByRole('button', { name: 'Pedir un cambio' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Pedir un cambio' }), { target: { value: 'Que c sea 5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pedir el cambio' }));

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      '/api/items/acme%2Ftienda%2350/changes',
      { headSha: 'def5678', path: 'web/src/Lista.tsx', from: 3, to: 3, quote: expect.stringContaining('const c = 4;'), request: 'Que c sea 5' },
    ]);
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith(expect.stringContaining('ronin hace el cambio en el taller')));
  });

  it('asks ronin about the lines selected in Código, right away, and shows the question there waiting for its answer (#898)', async () => {
    // Arrange
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));
    await screen.findByText('0 / 2 vistos');
    const from = document.querySelector('.fcard tr[data-k="n2"] td.c')!;
    const to = document.querySelector('.fcard tr[data-k="n3"] td.c')!;
    const range = document.createRange();
    range.setStart(from.firstChild ?? from, 0);
    range.setEnd(to, to.childNodes.length);
    // jsdom doesn't measure: where the menu goes doesn't matter here.
    range.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    // Act
    fireEvent.mouseUp(to);
    fireEvent.click(screen.getByRole('button', { name: 'Pregunta' }));
    const box = screen.getByRole('textbox', { name: 'Pregunta' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '¿Por qué 4?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));

    // Assert
    expect(box.maxLength).toBe(4000);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      '/api/items/acme%2Ftienda%2350/files/questions',
      { headSha: 'def5678', path: 'web/src/Lista.tsx', from: 2, to: 3, quote: expect.stringContaining('const c = 4;'), question: '¿Por qué 4?' },
    ]);
    expect(await screen.findByText('respondiendo…')).toBeTruthy();
    expect(screen.getByText('Pregunta a ronin, líneas 2–3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
  });

  it('starts a review on the whole file with Ctrl+Enter', async () => {
    const shell = show(person());
    await screen.findByText('0 / 2 vistos');
    fireEvent.click(screen.getAllByRole('button', { name: 'Comentar el archivo' })[1]);
    const box = document.getElementById('fcbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Va en lib/.' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      FILES,
      { action: 'comment', path: 'web/src/orden.ts', commitId: 'def5678', subject: 'file', text: 'Va en lib/.', review: true },
    ]);
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Empezaste una revisión: nadie la ve hasta que la mandes.'));
    // The PR, read again.
    await waitFor(() => expect(asked).toContain('/api/items/acme%2Ftienda%2350/detail'));
  });

  it('replies on a thread and resolves it', async () => {
    show(person());
    await screen.findByText('¿Por qué 4?');
    fireEvent.click(screen.getByRole('button', { name: 'Responder…' }));
    fireEvent.change(document.getElementById('fcbox')!, { target: { value: 'Porque sí.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Responder ya' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, { action: 'reply', commentId: 'C11', text: 'Porque sí.' }]);
    await waitFor(() => expect(document.getElementById('fcbox')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Resolver conversación' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual([FILES, { action: 'resolve', threadId: 'T1', resolved: true }]);
  });

  it("doesn't offer resolving a thread when the item's list doesn't (#1081)", async () => {
    // Arrange
    const read = itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: { ...PR, actions: [] }, doc: 'files', me: 'carla-dev' });

    // Act
    show(read);
    await screen.findByText('¿Por qué 4?');

    // Assert
    expect(screen.queryByRole('button', { name: 'Resolver conversación' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Responder…' })).toBeTruthy();
  });

  // #458: a conversation that's for another day, as a new issue of the repo.
  it('opens Nuevo issue from a thread, with the conversation and where it came from', async () => {
    show(person());
    await screen.findByText('¿Por qué 4?');
    fireEvent.click(screen.getByRole('button', { name: 'Crear issue' }));
    expect(S.newIssue).toMatchObject({
      repo: 'acme/tienda',
      title: '¿Por qué 4?',
      body: '> **ana-dev:**\n> ¿Por qué 4?\n\n---\nSurgió en #50, en [este hilo](https://github.com/acme/tienda/pull/50#discussion_r1) sobre `web/src/Lista.tsx` (línea 3).',
    });
    expect(posted).toEqual([]);
  });

  it('quotes the whole thread without pinging anyone again', () => {
    const t = {
      path: 'api/a.ts',
      line: null,
      url: 'https://github.com/acme/tienda/pull/7#discussion_r9',
      comments: [
        {
          id: 'C1',
          author: 'ana-dev',
          body: '@ronin-agent abrí un issue: extraer el formateo\nde fechas',
          createdAt: at,
          url: 'https://github.com/acme/tienda/pull/7#discussion_r9',
        },
        { id: 'C2', author: '', body: 'De acuerdo, `@scope/pkg` ya lo tiene.', createdAt: at, url: 'https://github.com/acme/tienda/pull/7#discussion_r10' },
      ],
    };
    expect(threadIssue(t, wordsOf(undefined))).toEqual({
      title: 'abrí un issue: extraer el formateo',
      body: '> **ana-dev:**\n> `@ronin-agent` abrí un issue: extraer el formateo\n> de fechas\n>\n> **alguien:**\n> De acuerdo, `@scope/pkg` ya lo tiene.\n\n---\nSurgió en #7, en [este hilo](https://github.com/acme/tienda/pull/7#discussion_r9) sobre `api/a.ts`.',
    });
  });

  // #368: in the thread at once, as being sent; undone if GitHub says no.
  it('shows a reply in its thread and a resolved thread at once, as they are sent', async () => {
    let release = () => {};
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    show(person());
    await screen.findByText('¿Por qué 4?');
    fireEvent.click(screen.getByRole('button', { name: 'Responder…' }));
    fireEvent.change(document.getElementById('fcbox')!, { target: { value: 'Porque sí.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Responder ya' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(document.getElementById('fcbox')).toBeNull();
    expect(document.querySelector('.tc.sending')?.textContent).toContain('Porque sí.');
    expect(document.querySelector('.tc.sending')?.textContent).toContain('enviando…');
    fireEvent.click(screen.getByRole('button', { name: 'Resolver conversación' }));
    await waitFor(() => expect(document.querySelector('.dthread summary')?.textContent).toContain('resuelto'));
    release();
    await waitFor(() => expect(posted).toHaveLength(2));
  });

  it("takes back a reply and a resolved thread GitHub said no to, with the reply's text in its box", async () => {
    show(person());
    await screen.findByText('¿Por qué 4?');
    failNext = 'GitHub no respondió';
    fireEvent.click(screen.getByRole('button', { name: 'Responder…' }));
    fireEvent.change(document.getElementById('fcbox')!, { target: { value: 'Porque sí.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Responder ya' }));
    await waitFor(() => expect((document.getElementById('fcbox') as HTMLTextAreaElement | null)?.value).toBe('Porque sí.'));
    expect(document.querySelector('.tc.sending')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    failNext = 'GitHub no respondió';
    fireEvent.click(screen.getByRole('button', { name: 'Resolver conversación' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    await waitFor(() => expect(document.querySelector('.dthread summary')?.textContent).not.toContain('resuelto'));
  });

  it('opens more lines of one file and then of another, and both stay open (#504)', async () => {
    const total = { path: 'web/src/total.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,1 +1,1 @@\n-const t = 0;\n+const t = 1;' };
    files.files.push(total);
    try {
      show(person());
      await screen.findByText('0 / 3 vistos');
      const card = (path: string) => document.querySelector(`.fcard[data-file="${path}"]`)!;
      const more = (path: string) => [...card(path).querySelectorAll<HTMLButtonElement>('tr.fgap button')].at(-1)!;
      const lines = (path: string) => card(path).querySelectorAll('tr.ln').length;
      const before = lines('web/src/Lista.tsx');

      fireEvent.click(more('web/src/Lista.tsx'));
      await waitFor(() => expect(lines('web/src/Lista.tsx')).toBeGreaterThan(before));
      const opened = lines('web/src/Lista.tsx');
      fireEvent.click(more('web/src/total.ts'));

      await waitFor(() => expect(lines('web/src/total.ts')).toBe(3));
      expect(lines('web/src/Lista.tsx')).toBe(opened);
    } finally {
      files.files.pop();
    }
  });

  it('marks files as viewed with v one after the other, each folding in place', async () => {
    // Arrange
    show(person());
    await screen.findByText('0 / 2 vistos');

    // Act
    fireEvent.keyDown(document, { key: 'v' });
    await waitFor(() => expect(posted).toHaveLength(1));
    const inView = document.querySelector('.ffile[aria-current="true"] .nm')?.textContent;
    fireEvent.keyDown(document, { key: 'v' });

    // Assert
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted).toEqual([
      [FILES, { action: 'viewed', path: 'web/src/Lista.tsx', viewed: true }],
      [FILES, { action: 'viewed', path: 'web/src/orden.ts', viewed: true }],
    ]);
    expect(inView).toBe('orden.ts');
    expect(document.querySelector('.seen-c')?.textContent).toBe('2 / 2 vistos');
    expect(document.querySelector('.seen-c')?.classList.contains('done')).toBe(true);
  });

  // As in GitHub: the file folds where it is, with no scrolling to another
  // one. Scrolling first and folding after left the view two files below.
  it('folds a file marked viewed with its checkbox in place, without scrolling to another one', async () => {
    // Arrange
    show(person());
    await screen.findByText('0 / 2 vistos');
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    const [first] = screen.getAllByLabelText('Visto');

    // Act
    fireEvent.click(first);

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, { action: 'viewed', path: 'web/src/Lista.tsx', viewed: true }]);
    expect(document.querySelector('[data-file="web/src/Lista.tsx"]')?.classList.contains('folded')).toBe(true);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it("offers neither Visto nor a review where the repo's integration has neither, and Ctrl+Enter comments at once (#970)", async () => {
    // Arrange
    const read = person();
    read.snap = {
      ...read.snap,
      capabilities: {
        'acme/tienda': {
          nativeAutoMerge: true,
          requiredChecks: true,
          webhooks: true,
          pendingReview: false,
          viewedFiles: false,
          reactions: true,
          ciJobs: true,
          publishReleases: true,
        },
      },
    };
    show(read);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Comentar el archivo' })).toHaveLength(2));

    // Act
    fireEvent.click(screen.getAllByRole('button', { name: 'Comentar el archivo' })[1]);
    const offered = screen.queryByRole('button', { name: 'Empezar una revisión' });
    const box = document.getElementById('fcbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Va en lib/.' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });

    // Assert
    expect(offered).toBeNull();
    expect(screen.queryAllByLabelText('Visto')).toEqual([]);
    expect(screen.queryByText(/vistos$/)).toBeNull();
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, { action: 'comment', path: 'web/src/orden.ts', commitId: 'def5678', subject: 'file', text: 'Va en lib/.' }]);
  });

  it('edits and deletes a pending comment, and sends the review from the toolbar', async () => {
    mine = {
      viewed: [],
      review: {
        id: 'R1',
        threads: [
          {
            id: 'PT1',
            path: 'web/src/orden.ts',
            subject: 'line',
            side: 'RIGHT',
            line: 1,
            startLine: null,
            originalLine: 1,
            isNew: true,
            comments: [{ id: 'PC1', body: 'Sobra.', createdAt: at }],
          },
        ],
      },
    };
    show(person());
    await screen.findByText('Sobra.');
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.change(document.getElementById('fcbox')!, { target: { value: 'Sobra, creo.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, { action: 'pending-edit', commentId: 'PC1', text: 'Sobra, creo.' }]);
    await waitFor(() => expect(document.getElementById('fcbox')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual([FILES, { action: 'pending-delete', commentId: 'PC1' }]);
    fireEvent.click(document.querySelector('.ftool .frevb')!);
    fireEvent.click(screen.getByRole('radio', { name: /Pedir cambios/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mandar revisión' }));
    await waitFor(() => expect(posted).toHaveLength(3));
    expect(posted[2]).toEqual([FILES, { action: 'submit', event: 'REQUEST_CHANGES', text: '', commitId: 'def5678', fixComments: false, autoMerge: false }]);
  });
  // A PR decided from the header (Aprobar, Cerrar) has no Ajustar: a review started is sent as any other.
  const ready = () =>
    itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: { ...PR, pr: { ...PR.pr!, isDraft: false } }, doc: 'files', me: 'carla-dev' });

  it('offers no Revisar on a PR decided from the header', async () => {
    // Act
    show(ready());
    await screen.findAllByRole('button', { name: 'Comentar el archivo' });

    // Assert
    expect(document.querySelector('.ftool .frevb')).toBeNull();
  });

  it('sends a review started on a PR decided from the header with Terminar revisión', async () => {
    // Arrange
    mine = {
      viewed: [],
      review: {
        id: 'R1',
        threads: [
          {
            id: 'PT1',
            path: 'web/src/orden.ts',
            subject: 'line',
            side: 'RIGHT',
            line: 1,
            startLine: null,
            originalLine: 1,
            isNew: true,
            comments: [{ id: 'PC1', body: 'Sobra.', createdAt: at }],
          },
        ],
      },
    };
    show(ready());
    await screen.findByText('Sobra.');

    // Act
    fireEvent.click(screen.getByRole('button', { name: /Terminar revisión/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mandar revisión' }));

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, expect.objectContaining({ action: 'submit', event: 'COMMENT', commitId: 'def5678' })]);
  });

  it('shows the presentation above the diffs: the files by category, the trivial ones and the findings folded (#898)', async () => {
    // Arrange
    presentation = PRESENTED;
    show(person());
    const card = await waitFor(() => {
      const found = document.querySelector('.pres');
      expect(found).toBeTruthy();

      return found!;
    });

    // Act
    const text = card.textContent;
    const folded = [...card.querySelectorAll('details')].map((d) => [d.querySelector('summary')!.textContent, d.open]);
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar la presentación' }));
    await waitFor(() => expect(document.querySelector('.pres')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Presentación' }));

    // Assert
    expect(text).toContain('Ordena la lista por fecha.');
    expect(text).toContain('Interfaz');
    expect(text).toContain('una lectura de ronin');
    expect(folded).toEqual([
      ['Cambios menores 1 · imports o menos de 4 líneas', false],
      ['Lo que merece atención 1', false],
    ]);
    await waitFor(() => expect(document.querySelector('.pres')).toBeTruthy());
  });

  it('asks ronin to present it, and says it is being made (#479)', async () => {
    // Arrange
    show(person());

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Presentar' }));

    // Assert
    await waitFor(() => expect(posted).toEqual([['/api/items/acme%2Ftienda%2350/files/presentation', { again: false }]]));
    expect(await screen.findByText('Presentación pedida…')).toBeTruthy();
  });

  it('says a presentation is of an earlier version, and offers to make it again (#479)', async () => {
    // Arrange
    presentation = { ...PRESENTED, headSha: 'abc1234' };
    show(person());

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Volver a presentar' }));

    // Assert
    await waitFor(() => expect(posted).toEqual([['/api/items/acme%2Ftienda%2350/files/presentation', { again: true }]]));
    expect(await screen.findByText('Presentación pedida…')).toBeTruthy();
  });

  it('sends a suggested question to the companion, on its lines, and the answer comes in the file (#898)', async () => {
    // Arrange
    presentation = PRESENTED;
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));
    await waitFor(() => expect(document.querySelector('.pres')).toBeTruthy());

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));

    // Assert
    await waitFor(() =>
      expect(posted).toEqual([
        [
          '/api/items/acme%2Ftienda%2350/files/questions',
          { headSha: 'def5678', path: 'web/src/Lista.tsx', from: 3, to: 3, quote: '', question: '¿Por qué 4?' },
        ],
      ]),
    );
    expect(await screen.findByText('respondiendo…')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Preguntada' })).toBeTruthy();
  });

  // Answered, its thread goes on: the reply hangs from the first question,
  // and a change ronin offers is made on a click, and followed there.
  const answered = (over: object = {}) => ({
    id: '1',
    headSha: 'def5678',
    path: 'web/src/Lista.tsx',
    from: 3,
    to: 3,
    quote: '',
    question: '¿Por qué 4?',
    answer: 'Es el máximo de la lista.',
    status: 'answered',
    error: null,
    askedBy: 'carla-dev',
    askedAt: at,
    parentId: null,
    proposedChange: null,
    resolvedBy: null,
    ...over,
  });
  const openPr = () =>
    show(
      itemRead({
        item: { id: 'acme/tienda#50', number: 50, kind: 'pr' },
        detail: detail({ ...PR, pr: { ...PR.pr!, isDraft: false } }),
        doc: 'files',
        me: 'carla-dev',
      }),
    );

  it("replies in a question's thread, in a review's reply box", async () => {
    // Arrange
    questions = [answered()];
    openPr();
    await waitFor(() => expect(document.querySelector('.dthread.asked')).toBeTruthy());
    fireEvent.click(within(document.querySelector<HTMLElement>('.dthread.asked')!).getByRole('button', { name: 'Responder…' }));

    // Act
    fireEvent.change(screen.getByRole('textbox', { name: 'Respuesta a ronin' }), { target: { value: '¿Y si son 5?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Responder' }));

    // Assert
    await waitFor(() =>
      expect(posted).toEqual([['/api/items/acme%2Ftienda%2350/files/questions', { parentId: '1', headSha: 'def5678', question: '¿Y si son 5?' }]]),
    );
    expect(await screen.findByText('respondiendo…')).toBeTruthy();
  });

  it('makes the change ronin offered on a click, and the thread says when it is done', async () => {
    // Arrange
    questions = [
      answered(),
      answered({ id: '2', parentId: '1', question: 'Hazlo con 5', answer: 'Cambiaría el 4 por 5.', proposedChange: 'Poner 5 en vez de 4' }),
    ];
    openPr();

    // Act
    fireEvent.click(await screen.findByRole('button', { name: 'Hacer el cambio' }));

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2350/changes', { headSha: 'def5678', questionId: '2', request: '' }]);
    expect(await screen.findByText(/Hecho, sin enviar/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hacer el cambio' })).toBeNull();
  });

  it('offers to make only the last change ronin proposed in the thread, as it was refined', async () => {
    // Arrange
    questions = [
      answered({ question: 'Hazlo con 5', answer: 'Cambiaría el 4 por 5.', proposedChange: 'Poner 5 en vez de 4' }),
      answered({
        id: '2',
        parentId: '1',
        question: 'Mejor 6, y en las dos listas',
        answer: 'Cambiaría el 4 por 6 en las dos.',
        proposedChange: 'Poner 6 en las dos listas',
      }),
    ];
    openPr();

    // Act
    const buttons = await screen.findAllByRole('button', { name: 'Hacer el cambio' });
    fireEvent.click(buttons[0]!);

    // Assert
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.closest('.turn')?.getAttribute('data-question')).toBe('2');
    await waitFor(() => expect(posted[0]).toEqual(['/api/items/acme%2Ftienda%2350/changes', { headSha: 'def5678', questionId: '2', request: '' }]));
  });

  it("shows a long thread's first question and its last turns, and the ones between on a click", async () => {
    // Arrange
    questions = [
      answered({ question: 'Primera' }),
      ...['Segunda', 'Tercera', 'Cuarta', 'Quinta'].map((question, i) => answered({ id: String(i + 2), parentId: '1', question })),
    ];
    openPr();
    await waitFor(() => expect(document.querySelector('.dthread.asked')).toBeTruthy());
    const thread = document.querySelector<HTMLElement>('.dthread.asked')!;
    const said = () => [...thread.querySelectorAll('.turn')].map((t) => t.getAttribute('data-question'));
    const folded = said();

    // Act
    fireEvent.click(within(thread).getByRole('button', { name: 'Mostrar 4 mensajes anteriores' }));

    // Assert
    expect(folded).toEqual(['1', '4', '5']);
    expect(said()).toEqual(['1', '2', '3', '4', '5']);
  });

  it('resolves a thread of questions for everyone, and it folds as a resolved review thread', async () => {
    // Arrange
    questions = [answered()];
    openPr();
    await waitFor(() => expect(document.querySelector('.dthread.asked')).toBeTruthy());
    const thread = document.querySelector<HTMLDetailsElement>('.dthread.asked')!;

    // Act
    fireEvent.click(within(thread).getByRole('button', { name: 'Resolver conversación' }));

    // Assert
    await waitFor(() => expect(within(thread).getByText('resuelto')).toBeTruthy());
    expect(posted).toEqual([['/api/items/acme%2Ftienda%2350/files/questions/1/resolve', { resolved: true }]]);
    expect(thread.open).toBe(false);
  });

  it('leaves a thread reopened open, though it was opened while resolved', async () => {
    // Arrange
    questions = [answered({ resolvedBy: 'beto-dev' })];
    openPr();
    await waitFor(() => expect(document.querySelector('.dthread.asked')).toBeTruthy());
    const thread = document.querySelector<HTMLDetailsElement>('.dthread.asked')!;
    thread.open = true;
    fireEvent(thread, new Event('toggle'));

    // Act
    fireEvent.click(await within(thread).findByRole('button', { name: 'Reabrir' }));

    // Assert
    await within(thread).findByRole('button', { name: 'Resolver conversación' });
    expect(thread.open).toBe(true);
  });

  it('deletes a thread once confirmed, also one someone else opened', async () => {
    // Arrange
    questions = [answered({ askedBy: 'beto-dev' }), answered({ id: '2', path: 'web/src/orden.ts' })];
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    openPr();
    await waitFor(() => expect(document.querySelectorAll('.dthread.asked')).toHaveLength(2));
    const [theirs] = [...document.querySelectorAll<HTMLElement>('.dthread.asked')];

    // Act
    fireEvent.click(within(theirs!).getByRole('button', { name: 'Borrar conversación' }));

    // Assert
    await waitFor(() => expect(document.querySelectorAll('.dthread.asked')).toHaveLength(1));
    expect(deleted).toEqual(['/api/items/acme%2Ftienda%2350/files/questions/1']);
  });

  // What was asked of ronin (#960): a question on line 3 of Lista.tsx, and a change asked from a selection of lines 2–3.
  const asked5 = () => ({
    id: '5',
    headSha: 'def5678',
    path: 'web/src/Lista.tsx',
    from: 2,
    to: 3,
    quote: 'const b = 3;',
    request: 'Que c sea 5',
    status: 'done',
    reply: 'Listo: c es 5.',
    subject: 'Poner 5',
    commitSha: 'c0ffee'.padEnd(40, '0'),
    files: ['web/src/Lista.tsx'],
    error: null,
    askedBy: 'carla-dev',
    askedAt: at,
    page: null,
    pick: null,
    questionId: null,
  });
  const row = (path: string) => document.querySelector<HTMLElement>(`.ffile[data-path="${path}"]`);

  it('marks the files with something asked of ronin in the tree, apart from GitHub, and «Con ronin» shows only those (#960)', async () => {
    // Arrange
    questions = [answered()];
    openPr();
    await waitFor(() => expect(row('web/src/Lista.tsx')?.querySelector('.rnk')?.textContent).toBe('1'));

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Con ronin · 1' }));

    // Assert
    expect(row('web/src/Lista.tsx')?.querySelector('.talk')?.textContent).toBe('1');
    await waitFor(() => expect(row('web/src/orden.ts')).toBeNull());
    expect(document.querySelectorAll('.fcard')).toHaveLength(1);
    // Said in the toolbar too: the tree may be hidden.
    expect(document.querySelector('.ftool')?.textContent).toContain('1 de 2 archivos');
  });

  it('leaves a change asked from a selection on its lines, as a thread with its state and its commit (#960)', async () => {
    // Arrange
    changes = [asked5()];

    // Act
    openPr();

    // Assert
    const thread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.dthread[data-change="5"]');
      expect(found).toBeTruthy();
      return found!;
    });
    expect(thread.querySelector('summary')?.textContent).toBe('Pedido a ronin, líneas 2–3sin enviar');
    expect(within(thread).getByRole('button', { name: 'c0ffee0' })).toBeTruthy();
    expect([...document.querySelectorAll('tr.ln.asked')].map((r) => r.getAttribute('data-k'))).toEqual(['n2', 'n3']);
    expect(row('web/src/Lista.tsx')?.querySelector('.rnk')?.textContent).toBe('1');
  });

  it('lists what was asked of ronin by file behind «ronin · N», and a row takes to its thread (#960)', async () => {
    // Arrange
    questions = [answered()];
    changes = [asked5()];
    openPr();
    const list = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.rn-panel');
      expect(found).toBeTruthy();
      return found!;
    });
    const scrolled = vi.mocked(Element.prototype.scrollIntoView);
    scrolled.mockClear();

    // Act
    fireEvent.click(within(list).getByRole('button', { name: /Que c sea 5/ }));

    // Assert
    expect(
      [...list.querySelectorAll('.rn-it')].map((b) => [
        b.querySelector('.kindc')?.textContent,
        b.querySelector('.rl')?.textContent,
        b.querySelector('.chip')?.textContent,
      ]),
    ).toEqual([
      ['pregunta', 'línea 3', 'respondida'],
      ['pedido', 'líneas 2–3', 'sin enviar · c0ffee0'],
    ]);
    expect(list.querySelector('.rn-file')?.textContent).toBe('web/src/Lista.tsx');
    expect(screen.getByRole('button', { name: 'ronin · 2' }).getAttribute('aria-pressed')).toBe('true');
    expect(list.querySelector('summary')?.textContent).toContain('1 sin enviar al pull request, ya en la preview');
    await waitFor(() => expect(scrolled.mock.contexts).toContain(document.querySelector('.dthread[data-change="5"]')));
  });
});

// A PR with hundreds of files (#504): each file's lines, once it comes near the view.
describe('Archivos, with the files far from the view', () => {
  // What the page watches, and how to bring one into view.
  let near: Map<Element, () => void>;
  beforeEach(() => {
    near = new Map();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private seen: (entries: Array<{ isIntersecting: boolean }>) => void) {}
        observe(el: Element) {
          near.set(el, () => this.seen([{ isIntersecting: true }]));
        }
        disconnect() {}
      },
    );
  });

  const lines = (card: number) => document.querySelectorAll('.fcard')[card].querySelectorAll('tr.ln').length;

  it('draws the first file, and the rest as tall as their lines without them', async () => {
    show(person());

    await screen.findByText('0 / 2 vistos');

    expect(lines(0)).toBe(5);
    expect(lines(1)).toBe(0);
    expect((document.querySelectorAll('.fcard')[1].querySelector('.fpend') as HTMLElement).style.height).toBe('37px');
  });

  it('draws a file once it comes near the view, and keeps it', async () => {
    show(person());
    await screen.findByText('0 / 2 vistos');
    const far = document.querySelectorAll('.fcard')[1];

    act(() => near.get(far)!());

    await waitFor(() => expect(lines(1)).toBe(1));
  });

  it('marks the file in view in the tree as the list scrolls, and k goes on from there', async () => {
    show(person());
    await screen.findByText('0 / 2 vistos');
    const current = () => document.querySelector('.ffile[aria-current="true"] .nm')?.textContent;

    // Without a layout every card is at the top: the last one is in view, on the next frame.
    fireEvent.scroll(document.getElementById('fdiffs')!);
    await waitFor(() => expect(current()).toBe('orden.ts'));

    fireEvent.keyDown(document, { key: 'k' });

    await waitFor(() => expect(current()).toBe('Lista.tsx'));
  });

  it('marks in the tree the file clicked or selected in, without scrolling', async () => {
    // Arrange
    show(person());
    await screen.findByText('0 / 2 vistos');
    const current = () => document.querySelector('.ffile[aria-current="true"] .nm')?.textContent;
    const card = (name: string) => [...document.querySelectorAll<HTMLElement>('.fcard')].find((c) => c.dataset.file?.endsWith(name))!;

    // Act
    fireEvent.pointerDown(card('orden.ts'));
    const first = current();
    fireEvent.pointerDown(card('Lista.tsx').querySelector('*') ?? card('Lista.tsx'));

    // Assert
    expect(first).toBe('orden.ts');
    expect(current()).toBe('Lista.tsx');
  });

  it('draws a file gone to from the tree at once, without waiting for the view', async () => {
    show(person());
    await screen.findByText('0 / 2 vistos');

    fireEvent.click(screen.getByRole('button', { name: /orden\.ts/ }));

    await waitFor(() => expect(lines(1)).toBe(1));
  });

  it('shows one of the commits, read only, and the unsent ones first in the menu (#946)', async () => {
    // Arrange
    const first = { sha: '1'.repeat(40), subject: 'Ordenar la lista', author: 'beto-dev', date: at };
    const second = { sha: '2'.repeat(40), subject: 'Agregar el orden', author: 'beto-dev', date: at };
    commits = { commits: [first, second], unsent: [{ sha: '3'.repeat(40), subject: 'Poner 5', by: 'carla-dev', at, files: 1 }], more: false };
    COMMIT_FILES[second.sha] = [{ path: 'web/src/orden.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+export const orden = 1;' }];
    show(person());
    await screen.findByText('0 / 2 vistos');

    // Act
    fireEvent.click(await screen.findByRole('button', { name: /Todos los commits/ }));
    const items = screen.getAllByRole('menuitemradio').map((b) => b.querySelector('b')!.textContent);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Agregar el orden/ }));

    // Assert
    expect(items).toEqual(['Todos los commits', 'Poner 5', 'Agregar el orden', 'Ordenar la lista']);
    expect(await screen.findByText('Commit 2 de 2 ▾')).toBeTruthy();
    expect(screen.getByText('Agregar el orden', { selector: '.subj' }).getAttribute('title')).toContain('Para comentar, en «Todos los commits».');
    await waitFor(() => expect(document.querySelectorAll('.fcard')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Comentar el archivo' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Siguiente' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens an unsent change from the chat over the preview on its commit, from the list «ronin · N», and goes back to all of them (#946)', async () => {
    // Arrange
    const sha = 'c0ffee'.padEnd(40, '0');
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    changes = [
      { id: '9', status: 'done', commitSha: sha, subject: 'Poner 5', request: 'Que c sea 5', askedBy: 'carla-dev', askedAt: at, files: ['web/src/Lista.tsx'] },
    ];
    commits = { ...ONE_COMMIT, unsent: [{ sha, subject: 'Poner 5', by: 'carla-dev', at, files: 1 }] };
    COMMIT_FILES[sha] = [{ path: 'web/src/Lista.tsx', status: 'modified', additions: 1, deletions: 1, patch: '@@ -3,1 +3,1 @@\n-const c = 4;\n+const c = 5;' }];
    show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));

    // Act
    fireEvent.click(await screen.findByRole('button', { name: /Que c sea 5/ }));

    // Assert
    expect(await screen.findByText('Sin enviar · 1 de 1 ▾')).toBeTruthy();
    expect(screen.getByText('Poner 5', { selector: '.subj' }).getAttribute('title')).toContain('No está en el pull request: no se comenta.');
    await waitFor(() => expect(document.querySelector('.fcard')?.textContent).toContain('const c = 5;'));

    fireEvent.click(screen.getByRole('button', { name: 'Ver todos los commits' }));

    expect(await screen.findByText('0 / 2 vistos')).toBeTruthy();
  });

  it('marks a file with the commits of ronin not sent, opens the first from the tree and goes back to its thread (#1028)', async () => {
    // Arrange
    const sha = 'c0ffee'.padEnd(40, '0');
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    changes = [
      {
        id: '9',
        status: 'done',
        commitSha: sha,
        subject: 'Poner 5',
        request: 'Que c sea 5',
        askedBy: 'carla-dev',
        askedAt: at,
        files: ['web/src/Lista.tsx'],
        path: 'web/src/Lista.tsx',
        from: 3,
        to: 3,
      },
    ];
    commits = { ...ONE_COMMIT, unsent: [{ sha, subject: 'Poner 5', by: 'carla-dev', at, files: 1 }] };
    COMMIT_FILES[sha] = [{ path: 'web/src/Lista.tsx', status: 'modified', additions: 1, deletions: 1, patch: '@@ -3,1 +3,1 @@\n-const c = 4;\n+const c = 5;' }];
    show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));
    const mark = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.ffile[data-path="web/src/Lista.tsx"] .ahead');
      expect(found).toBeTruthy();
      return found!;
    });
    const scrolled = vi.mocked(Element.prototype.scrollIntoView);

    // Act
    fireEvent.click(mark);
    const opened = await screen.findByText('Sin enviar · 1 de 1 ▾');
    scrolled.mockClear();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Assert
    expect(mark.textContent).toBe('↑1');
    expect(opened).toBeTruthy();
    expect(await screen.findByText('0 / 2 vistos')).toBeTruthy();
    await waitFor(() => expect(scrolled.mock.contexts).toContain(document.querySelector('.dthread[data-change="9"]')));
  });
});
