// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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
      comments: [{ id: 11, author: 'ana-dev', body: '¿Por qué 4?', createdAt: at, url: 'https://github.com/acme/tienda/pull/50#discussion_r1' }],
    },
  ],
};
let mine: { viewed: string[]; review: unknown } = { viewed: [], review: null };
let posted: Array<[string, unknown]> = [];
let clicks: Array<{ what: string; ms: number }> = [];
let asked: string[] = [];
// A write held until it's let go, and one GitHub says no to (#368).
let gate: Promise<void> | null = null;
let failNext: string | null = null;
// What ronin presented of the PR (#479), if anything.
let presentation: unknown = null;
beforeEach(() => {
  presentation = null;
  gate = null;
  failNext = null;
  posted = [];
  clicks = [];
  asked = [];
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
      // The PR's companion (#898): Archivos says it's open, and what was asked of it.
      if (url.endsWith('/files/watch')) return json({ ok: true });
      if (url.endsWith('/files/questions') && (!init?.method || init.method === 'GET')) return json({ questions: [] });
      if (url.endsWith('/files/questions')) {
        const q = JSON.parse(String(init?.body ?? 'null')) as Record<string, unknown>;
        posted.push([url, q]);
        return json({ question: { id: '7', ...q, answer: null, status: 'pending', error: null, askedBy: 'carla-dev', askedAt: at } });
      }
      // The whole file at the head, for "show more lines".
      if (url.includes('/files/content')) return json({ sha: 'def5678', text: WHOLE[new URL(url, 'http://x').searchParams.get('path') ?? ''] ?? '' });
      if (url.endsWith('/files/presentation') && (!init?.method || init.method === 'GET'))
        return json({ headSha: 'def5678', presentation, questions: [], reviewed: [] });
      if (url.endsWith('/files/presentation/questions')) {
        const asked = JSON.parse(String(init?.body ?? 'null')) as { path: string; part: number; question: string };
        posted.push([url, asked]);
        return json({
          question: {
            id: '1',
            path: asked.path,
            part: asked.part,
            question: asked.question,
            answer: null,
            status: 'pending',
            error: null,
            runId: null,
            askedBy: 'carla-dev',
            askedAt: at,
          },
        });
      }
      if (url.endsWith('/files/presentation/reviewed')) {
        const marked = JSON.parse(String(init?.body ?? 'null')) as { path: string; part: number };
        posted.push([url, marked]);
        return json({ reviewed: [`${marked.path}#${marked.part}`] });
      }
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
});
const person = () => itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: PR, doc: 'files', me: 'carla-dev' });
let shown: ReturnType<typeof person>;
function show(read: ReturnType<typeof person>) {
  shown = read;
  return showPage(<Item id={read.id} />, { snap: read.snap, data: read.data }).shell;
}
const FILES = '/api/items/acme%2Ftienda%2350/files/actions';

// Told in its own order: the new file first, then the one it changes.
const PRESENTED = {
  repo: 'acme/tienda',
  pr: 50,
  headSha: 'def5678',
  status: 'ready',
  source: 'reading',
  error: null,
  runIds: [],
  requestedBy: 'carla-dev',
  requestedAt: at,
  finishedAt: at,
  data: {
    summary: ['Ordena la lista por fecha.'],
    files: [
      {
        path: 'web/src/orden.ts',
        summary: 'El orden, nuevo.',
        parts: [
          {
            from: 1,
            to: 1,
            name: 'orden',
            text: 'El criterio.',
            kind: 'decision',
            questions: [{ question: '¿Por qué por fecha?', answer: 'Lo pidió @ana-dev en el issue.' }],
          },
        ],
        uncovered: [],
        lines: 1,
        covered: 1,
      },
      {
        path: 'web/src/Lista.tsx',
        summary: 'La lista lo usa.',
        parts: [{ from: 2, to: 2, name: 'b', text: 'Ahora vale 3.' }],
        uncovered: [{ from: 3, to: 3 }],
        lines: 3,
        covered: 2,
      },
    ],
    lines: 4,
    covered: 3,
    dropped: [],
  },
};

describe('Archivos', () => {
  it('comments a range of lines at once, with a suggestion', async () => {
    show(person());
    await screen.findByText('0 de 2 vistos');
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
    await screen.findByText('0 de 2 vistos');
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

  it('asks ronin about the lines selected in Código, right away, and shows the question there waiting for its answer (#898)', async () => {
    // Arrange
    const ready = detail({ ...PR, pr: { ...PR.pr!, isDraft: false } });
    show(itemRead({ item: { id: 'acme/tienda#50', number: 50, kind: 'pr' }, detail: ready, doc: 'files', me: 'carla-dev' }));
    await screen.findByText('0 de 2 vistos');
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
    fireEvent.change(screen.getByRole('textbox', { name: 'Pregunta' }), { target: { value: '¿Por qué 4?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));

    // Assert
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([
      '/api/items/acme%2Ftienda%2350/files/questions',
      { headSha: 'def5678', path: 'web/src/Lista.tsx', from: 2, to: 3, quote: expect.stringContaining('const c = 4;'), question: '¿Por qué 4?' },
    ]);
    expect(await screen.findByText('ronin está respondiendo…')).toBeTruthy();
    expect(screen.getByText('líneas 2–3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
  });

  it('starts a review on the whole file with Ctrl+Enter', async () => {
    const shell = show(person());
    await screen.findByText('0 de 2 vistos');
    fireEvent.click(screen.getAllByRole('button', { name: 'Comentar archivo' })[1]);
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
    expect(posted[0]).toEqual([FILES, { action: 'reply', commentId: 11, text: 'Porque sí.' }]);
    await waitFor(() => expect(document.getElementById('fcbox')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Resolver conversación' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual([FILES, { action: 'resolve', threadId: 'T1', resolved: true }]);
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
          id: 1,
          author: 'ana-dev',
          body: '@ronin-agent abrí un issue: extraer el formateo\nde fechas',
          createdAt: at,
          url: 'https://github.com/acme/tienda/pull/7#discussion_r9',
        },
        { id: 2, author: '', body: 'De acuerdo, `@scope/pkg` ya lo tiene.', createdAt: at, url: 'https://github.com/acme/tienda/pull/7#discussion_r10' },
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
      await screen.findByText('0 de 3 vistos');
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

  it('marks a file as viewed with v, and goes on to the next one not viewed', async () => {
    show(person());
    await screen.findByText('0 de 2 vistos');
    fireEvent.keyDown(document, { key: 'v' });
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, { action: 'viewed', path: 'web/src/Lista.tsx', viewed: true }]);
    expect(document.querySelector('.ffile[aria-current="true"] .nm')?.textContent).toBe('orden.ts');
    expect(document.querySelector('.fseen')?.textContent).toBe('1 de 2 vistos');
  });

  // Folding alone kept the scroll where it was: what was below the file
  // jumped up by all its lines, past the next one.
  it('marks a file as viewed with its checkbox, and goes on to the next one not viewed', async () => {
    show(person());
    await screen.findByText('0 de 2 vistos');

    const [first] = screen.getAllByLabelText('Visto');
    fireEvent.click(first);

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual([FILES, { action: 'viewed', path: 'web/src/Lista.tsx', viewed: true }]);
    expect(document.querySelector('.ffile[aria-current="true"] .nm')?.textContent).toBe('orden.ts');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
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
            comments: [{ nodeId: 'PC1', id: 1, body: 'Sobra.', createdAt: at }],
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
  it('presents the PR stop by stop, its lines lit, with ← → and Esc (#479)', async () => {
    presentation = PRESENTED;
    show(person());
    fireEvent.click(await screen.findByRole('button', { name: /^Presentar/ }));

    const balloon = await waitFor(() => document.querySelector('.balloon')!);
    const first = balloon.textContent;
    const rail = document.querySelector('.tour-rail')!.textContent;
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await waitFor(() => expect(document.querySelector('.balloon h3')!.textContent).toBe('orden.ts'));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await waitFor(() => expect(document.querySelector('.balloon h3')!.textContent).toBe('b'));
    const lista = document.querySelector('[data-file="web/src/Lista.tsx"]')!;
    const lit = [...lista.querySelectorAll('tr.lit')].map((r) => r.getAttribute('data-k'));
    const uncovered = [...lista.querySelectorAll('tr.uncov')].map((r) => r.getAttribute('data-k'));
    const order = [...document.querySelectorAll('.fcard')].map((c) => c.getAttribute('data-file'));
    const banner = document.querySelector('.tour-banners')!.textContent;
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(first).toContain('Ordena la lista por fecha.');
    expect(rail).toContain('Explica 3 de 4 líneas de código cambiadas · 1 sin explicar');
    expect(order).toEqual(['web/src/orden.ts', 'web/src/Lista.tsx']);
    // The removed line goes lit with the one that replaced it.
    expect(lit).toEqual(['o2', 'n2']);
    expect(uncovered).toEqual(['n3']);
    expect(banner).toContain('Una lectura de ronin, no la del autor');
    await waitFor(() => expect(document.querySelector('.balloon')).toBeNull());
  });

  it('asks ronin to present it, and says it is being made (#479)', async () => {
    show(person());

    fireEvent.click(await screen.findByRole('button', { name: 'Presentar' }));

    await waitFor(() => expect(posted).toEqual([['/api/items/acme%2Ftienda%2350/files/presentation', { again: false }]]));
    expect(await screen.findByText('Presentación pedida…')).toBeTruthy();
  });

  it('says a presentation is of an earlier version, and offers to make it again (#479)', async () => {
    presentation = { ...PRESENTED, headSha: 'abc1234' };
    show(person());

    fireEvent.click(await screen.findByRole('button', { name: /versión anterior/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rehacer la presentación' }));

    await waitFor(() => expect(posted).toEqual([['/api/items/acme%2Ftienda%2350/files/presentation', { again: true }]]));
    await waitFor(() => expect(document.querySelector('.tour-banners')).toBeNull());
    expect(screen.getByText('Presentación pedida…')).toBeTruthy();
  });

  it('takes a suggested question to the person’s review, asks one of its own and marks the part (#479)', async () => {
    presentation = PRESENTED;
    show(person());
    fireEvent.click(await screen.findByRole('button', { name: /^Presentar/ }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await waitFor(() => expect(document.querySelector('.balloon h3')!.textContent).toBe('orden'));

    fireEvent.click(screen.getByRole('button', { name: /^Preguntar/ }));
    fireEvent.click(screen.getByText('¿Por qué por fecha?'));
    fireEvent.click(screen.getByRole('button', { name: 'Comentar en estas líneas' }));
    await waitFor(() => expect(posted.length).toBe(1));
    fireEvent.change(screen.getByLabelText('Tu pregunta sobre esta parte'), { target: { value: '¿Y si no hay fecha?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preguntar' }));
    await screen.findByText('ronin está respondiendo…');
    fireEvent.click(screen.getByRole('button', { name: 'Me convence' }));

    await waitFor(() =>
      expect(posted).toEqual([
        [
          FILES,
          {
            action: 'comment',
            path: 'web/src/orden.ts',
            commitId: 'def5678',
            subject: 'line',
            side: 'RIGHT',
            line: 1,
            text: '¿Por qué por fecha?\n\n> Lo pidió `@ana-dev` en el issue.\n> — ronin, en la presentación del pull request',
            review: true,
          },
        ],
        [
          '/api/items/acme%2Ftienda%2350/files/presentation/questions',
          { headSha: 'def5678', path: 'web/src/orden.ts', part: 0, question: '¿Y si no hay fecha?' },
        ],
        ['/api/items/acme%2Ftienda%2350/files/presentation/reviewed', { headSha: 'def5678', path: 'web/src/orden.ts', part: 0, on: true }],
      ]),
    );
    expect(await screen.findByRole('button', { name: '✓ Me convence' })).toBeTruthy();
    expect(document.querySelector('.tour-rail')!.textContent).toContain('Te convencen 1 de 2 partes');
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

    await screen.findByText('0 de 2 vistos');

    expect(lines(0)).toBe(5);
    expect(lines(1)).toBe(0);
    expect((document.querySelectorAll('.fcard')[1].querySelector('.fpend') as HTMLElement).style.height).toBe('37px');
  });

  it('draws a file once it comes near the view, and keeps it', async () => {
    show(person());
    await screen.findByText('0 de 2 vistos');
    const far = document.querySelectorAll('.fcard')[1];

    act(() => near.get(far)!());

    await waitFor(() => expect(lines(1)).toBe(1));
  });

  it('marks the file in view in the tree as the list scrolls, and k goes on from there', async () => {
    show(person());
    await screen.findByText('0 de 2 vistos');
    const current = () => document.querySelector('.ffile[aria-current="true"] .nm')?.textContent;

    // Without a layout every card is at the top: the last one is in view, on the next frame.
    fireEvent.scroll(document.getElementById('fdiffs')!);
    await waitFor(() => expect(current()).toBe('orden.ts'));

    fireEvent.keyDown(document, { key: 'k' });

    await waitFor(() => expect(current()).toBe('Lista.tsx'));
  });

  it('draws a file gone to from the tree at once, without waiting for the view', async () => {
    show(person());
    await screen.findByText('0 de 2 vistos');

    fireEvent.click(screen.getByRole('button', { name: /orden\.ts/ }));

    await waitFor(() => expect(lines(1)).toBe(1));
  });
});
