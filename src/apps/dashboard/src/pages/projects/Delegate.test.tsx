// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { Project } from './Project.js';

// Delegating several of a project's issues at once (#1146): what can be
// marked, the dialog, and the order they're done in.

const REPO = 'acme/tienda';
const issue = (n: number, fields: Record<string, unknown> = {}) => ({
  item: `tienda/SAN-${n}`,
  key: `SAN-${n}`,
  title: `Paso ${n}`,
  url: '',
  state: 'Por hacer',
  open: true,
  done: false,
  inRonin: false,
  delegated: false,
  repo: null,
  assignee: null as string | null,
  started: false,
  now: null as string | null,
  waits: [] as unknown[],
  changes: [] as unknown[],
  ...fields,
});
const PROJECT = {
  id: 'project:4',
  repo: REPO,
  workspace: 'tienda',
  tracker: 'jira',
  trackerName: 'JIRA',
  kind: 'epic',
  term: { one: 'épico', many: 'épicos', article: 'el', prefix: '' },
  key: 'SAN-20',
  title: 'Pagos en línea',
  url: '',
  state: 'En curso',
  open: true,
  followed: false,
  finished: false,
  readAt: new Date().toISOString(),
  issues: [
    issue(21),
    issue(22, { done: true, open: false }),
    issue(23, { assignee: 'Beto Ruiz' }),
    issue(24),
    issue(25, { inRonin: true }),
    issue(26, { inRonin: true, delegated: true, now: 'queued' }),
  ],
  specs: [] as unknown[],
  body: '',
  slots: 3,
  order: null as unknown,
};

type Answer = (path: string, body: Record<string, unknown>) => unknown;
const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
let answer: Answer;

beforeEach(() => {
  sent.length = 0;
  answer = () => ({});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/, '');
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (init?.method === 'POST') sent.push({ path, body });
    const json = path.includes('/branches')
      ? { root: 'main', branches: [{ name: 'main', change: null }] }
      : path.includes('/run-choices')
        ? { level: 'balanced', agents: [] }
        : path === '/api/projects/4'
          ? { project: PROJECT }
          : answer(path, body);

    return new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});
afterEach(() => {
  cleanup();
  resetShell();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const show = (over: Record<string, unknown> = {}, shell = testShell()) => {
  showPage(<Project id="project:4" />, {
    shell,
    snap: testSnapshot({ projects: [PROJECT] } as unknown as Partial<Snapshot>),
    data: [[['project', 'project:4'], { ...PROJECT, ...over }]],
  });

  return shell;
};
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const marked = () => screen.queryAllByRole<HTMLInputElement>('checkbox', { checked: true }).map((c) => c.getAttribute('aria-label'));

describe('marking the issues of a project', () => {
  it('lets mark what’s still to do, imported or not, and says why the rest can’t', () => {
    // Act
    show();

    // Assert
    expect(box(/SAN-21/).disabled).toBe(false);
    expect(box(/SAN-25/).disabled).toBe(false);
    expect([box(/SAN-22/), box(/SAN-26/)].map((c) => [c.disabled, c.getAttribute('aria-label')])).toEqual([
      [true, 'SAN-22: Ya está completado'],
      [true, 'SAN-26: Ya está delegado'],
    ]);
  });

  it('marks a range with Shift, without what can’t be marked nor what someone else has', () => {
    // Arrange
    show();
    const click = (name: RegExp, shiftKey = false) => {
      fireEvent.mouseDown(box(name), { shiftKey });
      fireEvent.click(box(name), { shiftKey });
    };

    // Act
    click(/SAN-21/);
    click(/SAN-25/, true);

    // Assert
    expect(marked()).toEqual(['Marcar SAN-21', 'Marcar SAN-24', 'Marcar SAN-25']);
    expect(screen.getByRole('region', { name: 'Lo marcado' }).textContent).toContain('3 marcados');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar marcas' }));
    expect(marked()).toEqual([]);
  });
});

describe('the dialog that delegates them', () => {
  const open = (...keys: RegExp[]) => {
    for (const key of keys) fireEvent.click(box(key));
    fireEvent.click(screen.getByRole('button', { name: /^Delegar \d/ }));

    return screen.getByRole('dialog');
  };
  const button = (dialog: HTMLElement, name: string) => within(dialog).getByRole<HTMLButtonElement>('button', { name });

  it('leaves out what changed in the tracker, and delegates the rest with what was said', async () => {
    // Arrange
    answer = (path) =>
      path.endsWith('/check') ? { changed: [{ item: 'tienda/SAN-24', key: 'SAN-24', why: 'Se cerró' }], repos: [REPO], repo: REPO } : { done: 2, failed: [] };
    const shell = show();
    const dialog = open(/SAN-21/, /SAN-24/, /SAN-25/);
    await within(dialog).findByText('Se cerró');
    await waitFor(() => expect(button(dialog, 'Delegar').disabled).toBe(false));

    // Act
    fireEvent.change(within(dialog).getByLabelText('Lo que ya sabes del orden'), { target: { value: 'SAN-21 va antes' } });
    fireEvent.click(button(dialog, 'Delegar'));

    // Assert
    await waitFor(() => expect(sent.at(-1)?.path).toBe('/api/projects/4/delegate'));
    expect(sent.at(-1)?.body).toEqual({
      items: [
        { item: 'tienda/SAN-21', state: 'Por hacer', assignee: null },
        { item: 'tienda/SAN-25', state: 'Por hacer', assignee: null },
      ],
      repo: REPO,
      text: '',
      said: 'SAN-21 va antes',
    });
    await waitFor(() => expect(shell.toast).toHaveBeenCalledWith('Delegados: 2 issues.'));
  });

  it('doesn’t delegate without knowing the repository, when there are several', async () => {
    // Arrange
    answer = (_path, body) => ({ changed: [], repos: ['acme/api', REPO], ...(body.repo ? { repo: body.repo } : {}) });
    show();

    // Act
    const dialog = open(/SAN-21/, /SAN-24/);
    const pick = await within(dialog).findByLabelText('Repositorio');
    const before = button(dialog, 'Delegar').disabled;
    fireEvent.change(pick, { target: { value: REPO } });

    // Assert
    expect(before).toBe(true);
    await waitFor(() => expect(button(dialog, 'Delegar').disabled).toBe(false));
  });
});

describe('the order of the ones delegated together', () => {
  const wait = (n: number) => ({ item: `tienda/SAN-${n}`, key: `SAN-${n}`, why: 'Usa la tabla que crea', from: 'read' });
  const going = (n: number, fields: Record<string, unknown>) => issue(n, { inRonin: true, delegated: true, ...fields });

  it('says which one each waits for, and starts one without waiting', async () => {
    // Arrange
    const issues = [going(21, { now: 'queued' }), going(24, { now: 'waiting', waits: [wait(21)] })];
    show({ issues, order: { state: 'ready', items: issues.map((i) => i.item) } });

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Ver el orden' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Paso 24/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Empezar sin esperar' }));

    // Assert
    expect(screen.getByRole('button', { name: 'Espera a SAN-21: Paso 21' })).toBeTruthy();
    expect(dialog.textContent).toContain('Usa la tabla que crea');
    await waitFor(() => expect(sent).toEqual([{ path: '/api/projects/4/start', body: { items: ['tienda/SAN-24'] } }]));
  });

  it('doesn’t wait any more for one that’s done', () => {
    show({ issues: [going(21, { done: true, open: false }), going(24, { now: 'queued', waits: [wait(21)] })] });

    expect(screen.queryByRole('button', { name: /^Espera a/ })).toBeNull();
    expect(screen.getByText('En cola')).toBeTruthy();
  });

  it('when it couldn’t be worked out, asks how to go on', async () => {
    // Arrange
    const issues = [going(21, { now: 'ordering' }), going(24, { now: 'ordering' })];
    show({ issues, order: { state: 'failed', items: issues.map((i) => i.item) } });

    // Act
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empezar sin orden' }));

    // Assert
    await waitFor(() => expect(sent.map((s) => s.path)).toEqual(['/api/projects/4/retry', '/api/projects/4/start']));
  });
});
