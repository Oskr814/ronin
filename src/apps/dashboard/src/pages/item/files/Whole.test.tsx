// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import { chatRefs, setChatRefs } from '@apps/dashboard/src/lib/chat/refs.js';
import { forgetViews } from '@apps/dashboard/src/lib/view-state.js';
import { Item } from '../Item.js';
import { detail, doc, itemRead } from '../test-view.js';

// A file of the repository shown whole in Archivos (#1146), and the tree with all of them.

const KEY = 'acme/tienda#50';
const sha = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const PATHS = ['README.md', 'logo.png', 'web/src/Lista.tsx', 'web/src/orden.ts', 'web/src/comun/fechas.ts'];
const TEXTS: Record<string, unknown> = {
  'web/src/Lista.tsx': { text: 'const a = 1;\nconst b = 3;\nconst d = 5;\n' },
  'web/src/comun/fechas.ts': { text: 'export const hoy = 1;\n' },
  'logo.png': { text: null, why: 'binary' },
};
const files = {
  pr: 50,
  author: 'beto-dev',
  headSha: sha,
  files: [
    {
      path: 'web/src/Lista.tsx',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1,3 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const d = 5;',
    },
    { path: 'web/src/orden.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+export const orden = 1;' },
  ],
  threads: [],
};
const PR = detail({
  ref: { kind: 'pr', number: 50 },
  issue: undefined,
  pr: doc({
    number: 50,
    title: 'Ordenar la lista',
    author: 'beto-dev',
    url: 'https://github.com/acme/tienda/pull/50',
    baseRefName: 'main',
    headRefName: 'orden',
    decisions: [],
  }),
  actions: [],
});
let read: string[] = [];
let fails = false;

beforeEach(() => {
  read = [];
  fails = false;
  setChatRefs(KEY, []);
  forgetViews();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn() as never;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      const path = url.searchParams.get('path') ?? '';
      if (url.pathname === '/api/repos/acme/tienda/files') return json({ paths: PATHS, more: false });
      if (url.pathname === '/api/repos/acme/tienda/files/content') {
        read.push(`${url.searchParams.get('sha')!.slice(0, 1)}:${path}`);
        return fails ? json({ error: 'HTTP 502' }, 502) : json(TEXTS[path]);
      }
      if (url.pathname.endsWith('/files/mine')) return json({ viewed: [], review: null });
      if (url.pathname.endsWith('/files/visit')) return json({ since: null, unviewed: [] });
      if (url.pathname.endsWith('/commits')) return json({ commits: [], unsent: [], more: false });
      if (url.pathname.endsWith('/files')) return json(files);
      return json(url.pathname.endsWith('/detail') ? PR : {});
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  S.whole = {};
  vi.unstubAllGlobals();
});

const card = (path: string) => document.querySelector<HTMLElement>(`.fcard[data-file="${path}"]`);
const whole = () => document.querySelector<HTMLElement>('.fcard.whole');
async function open() {
  const page = itemRead({ item: { id: KEY, number: 50, kind: 'pr' }, detail: PR, doc: 'files', me: 'carla-dev' });
  showPage(<Item id={page.id} />, { snap: page.snap, data: page.data });
  await waitFor(() => expect(card('web/src/Lista.tsx') ?? whole()).toBeTruthy());
}
const eye = (path: string) => within(card(path)!).getAllByRole('link', { name: 'Ver el archivo entero' })[0]!;
async function openRepo() {
  fireEvent.click(screen.getByRole('button', { name: /Mostrar los archivos/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Repositorio' }));
  await screen.findByRole('button', { name: /README\.md/ });
}

describe('a file shown whole', () => {
  it('opens from its card in the place of the diffs, with the lines added marked, and goes back', async () => {
    await open();

    fireEvent.click(eye('web/src/Lista.tsx'));
    await waitFor(() => expect(whole()!.querySelectorAll('tr')).toHaveLength(3));
    const added = [...whole()!.querySelectorAll('tr.add')].map((r) => r.textContent);
    const during = card('web/src/orden.ts');
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));

    expect(added).toEqual(['2const b = 3;']);
    expect(during).toBeNull();
    expect(whole()).toBeNull();
    expect(card('web/src/orden.ts')).toBeTruthy();
  });

  it('is a link too: Ctrl and a click leaves it to the browser', async () => {
    await open();
    const link = eye('web/src/Lista.tsx');

    fireEvent.click(link, { ctrlKey: true });

    expect(link.getAttribute('href')).toContain(`file=web%2Fsrc%2FLista.tsx&at=${sha}`);
    expect(whole()).toBeNull();
  });

  it('closes with Escape, and goes to its change', async () => {
    await open();
    fireEvent.click(eye('web/src/Lista.tsx'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    const closed = whole();

    fireEvent.click(eye('web/src/Lista.tsx'));
    fireEvent.click(await screen.findByRole('button', { name: 'Ver el cambio' }));

    expect(closed).toBeNull();
    expect(whole()).toBeNull();
    expect(card('web/src/Lista.tsx')).toBeTruthy();
  });

  it('shows the commit its link says, on its line, with a way to the last one', async () => {
    S.whole[KEY] = { path: 'web/src/Lista.tsx', sha: OLD, line: 3 };

    await open();
    await waitFor(() => expect(whole()!.querySelector('tr.sel')?.textContent).toBe('3const d = 5;'));
    const marked = whole()!.querySelectorAll('tr.add').length;
    fireEvent.click(screen.getByRole('button', { name: 'Ver el último' }));
    await waitFor(() => expect(read).toHaveLength(2));

    expect(marked).toBe(0);
    expect(read).toEqual(['b:web/src/Lista.tsx', 'a:web/src/Lista.tsx']);
    expect(screen.queryByRole('button', { name: 'Ver el último' })).toBeNull();
  });

  it('marks the line whose number is clicked, and takes it out', async () => {
    await open();
    fireEvent.click(eye('web/src/Lista.tsx'));
    const number = await screen.findByText('2', { selector: '.whole td.n' });

    fireEvent.click(number);
    const line = S.whole[KEY]?.line;
    fireEvent.click(number);

    expect(line).toBe(2);
    expect(S.whole[KEY]?.line).toBeUndefined();
  });

  it('says why a file has no text, and tries again one that could not be read', async () => {
    S.whole[KEY] = { path: 'logo.png', sha };
    await open();
    const link = screen.getByRole('link', { name: 'En GitHub' }).getAttribute('href');
    const binary = await screen.findByText('Es un archivo binario: se puede ver en GitHub.');
    cleanup();

    fails = true;
    S.whole[KEY] = { path: 'web/src/comun/fechas.ts', sha };
    await open();
    await screen.findByText(/No se pudo leer el archivo: HTTP 502/);
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));

    expect(binary).toBeTruthy();
    expect(link).toBe(`https://github.com/acme/tienda/blob/${sha}/logo.png`);
    await waitFor(() => expect(whole()!.querySelector('td.c')?.textContent).toBe('export const hoy = 1;'));
  });

  it('adds the lines selected to the chat', async () => {
    await open();
    fireEvent.click(eye('web/src/Lista.tsx'));
    await waitFor(() => expect(whole()!.querySelectorAll('tr')).toHaveLength(3));
    const [first, last] = [1, 2].map((n) => whole()!.querySelector(`tr[data-line="${n}"] td.c`)!);
    const range = { getBoundingClientRect: () => new DOMRect(0, 0, 10, 10) };
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'const a = 1;\nconst b = 3;',
      rangeCount: 1,
      anchorNode: first,
      focusNode: last,
      getRangeAt: () => range,
      removeAllRanges: () => {},
    } as never);

    fireEvent.mouseUp(first!);
    fireEvent.click(await screen.findByTitle('Sumar estas líneas a la conversación'));

    expect(chatRefs(KEY)).toEqual([{ kind: 'code', path: 'web/src/Lista.tsx', from: 1, to: 2, sha }]);
  });
});

describe('the tree with all the repository', () => {
  it('opens any file, also one the pull request does not change', async () => {
    await open();
    await openRepo();

    fireEvent.click(screen.getByRole('button', { name: 'web/src' }));
    fireEvent.click(screen.getByRole('button', { name: 'comun' }));
    fireEvent.click(screen.getByRole('button', { name: /fechas\.ts/ }));
    await screen.findByText('Sin cambios');

    expect(read).toEqual(['a:web/src/comun/fechas.ts']);
    expect(S.whole[KEY]).toEqual({ path: 'web/src/comun/fechas.ts', sha });
  });

  it('finds one by its path, the ones with it in the name first', async () => {
    await open();
    await openRepo();

    fireEvent.change(screen.getByPlaceholderText('Buscar en el repositorio'), { target: { value: 'o' } });
    const found = [...document.querySelectorAll('.rfile')].map((f) => f.getAttribute('title'));
    fireEvent.change(screen.getByPlaceholderText('Buscar en el repositorio'), { target: { value: 'nada' } });

    expect(found).toEqual(['logo.png', 'web/src/orden.ts', 'web/src/comun/fechas.ts']);
    expect(screen.getByText('Ningún archivo coincide.')).toBeTruthy();
  });

  it('goes to a change from the list of the ones that change, closing the file', async () => {
    S.whole[KEY] = { path: 'web/src/comun/fechas.ts', sha };
    await open();
    fireEvent.click(screen.getByRole('button', { name: /Mostrar los archivos/ }));

    fireEvent.click(document.querySelector('.ffile[data-path="web/src/orden.ts"]')!);

    expect(whole()).toBeNull();
    expect(card('web/src/orden.ts')).toBeTruthy();
  });
});
