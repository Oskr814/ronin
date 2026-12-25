// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import type { ItemDetail } from '@apps/dashboard/src/shell/hooks.js';
import { Item } from './Item.js';
import { detail, inMenu, itemRead } from './test-view.js';

// Delegar reads the issue again in its tracker as its dialog opens (#1146).

type Answer = { status: number; body: unknown };
const NOW = { state: 'Todo', assignee: 'Ana Torres' };
let sent: Array<[string, unknown]>;
let check: Answer;

beforeEach(() => {
  sent = [];
  check = { status: 200, body: { stop: null, changed: [], now: NOW } };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const answer = ({ status, body }: Answer) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST' && path !== '/api/timings') sent.push([path.split('/').at(-1)!, JSON.parse(String(init.body))]);
    if (path.endsWith('/delegate-check')) return answer(check);
    if (path.includes('/branches')) return answer({ status: 200, body: { root: 'main', branches: [{ name: 'main', committedAt: null, change: null }] } });
    if (path.endsWith('/detail')) return answer({ status: 200, body: pending });

    return answer({ status: 200, body: {} });
  });
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

const pending = detail({
  ref: { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' } },
  issue: undefined,
  pr: undefined,
  work: { tracker: 'Linear', key: 'ENG-12', title: 'El PDF', body: '', url: '', status: 'open', stateName: 'Todo', assignee: null, comments: [] },
  actions: [inMenu({ id: 'assign' as const, label: 'Delegar', command: 'delegar', help: 'Lo toma enseguida.', primary: true, preview: '' })],
} as Partial<ItemDetail>);

const open = (shownDetail = pending, name = 'Delegar') => {
  const shown = itemRead({
    item: { id: 'tienda/ENG-12', number: undefined, key: 'ENG-12', title: 'El PDF', status: 'open', listed: false, pr: undefined },
    detail: shownDetail,
    doc: 'issue',
  });
  showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: shown.data });
  fireEvent.click(screen.getByRole('button', { name }));

  return screen.getByRole('dialog');
};
const yes = () => document.getElementById('dlg-yes') as HTMLButtonElement;

describe('delegating an issue from its page', () => {
  it('says what changed since the page was read, and delegates it as it is now if the person goes on', async () => {
    // Arrange
    check.body = { stop: null, changed: ['Ahora está a nombre de Ana Torres'], now: NOW };

    // Act
    const dialog = open();
    const before = yes().disabled;
    await screen.findByText('Ahora está a nombre de Ana Torres');
    await waitFor(() => expect(yes().disabled).toBe(false));
    fireEvent.click(yes());

    // Assert
    expect(before).toBe(true);
    expect(dialog.textContent).toContain('Cambió en Linear');
    await waitFor(() => expect(sent.map(([path]) => path)).toEqual(['delegate-check', 'actions']));
    expect(sent.map(([, body]) => body)).toEqual([{ seen: { state: 'Todo', assignee: null } }, { action: 'assign', seen: NOW }]);
  });

  it('doesn’t delegate one that was closed or that someone delegated', async () => {
    check.body = { stop: 'Alguien ya lo delegó', changed: [], now: NOW };

    open();

    expect(await screen.findByText('Alguien ya lo delegó: no se puede delegar.')).toBeTruthy();
    expect(yes().disabled).toBe(true);
  });

  it('takes up again one whose work had ended, without a base branch when its pull request is still open', async () => {
    // Arrange
    const resumed = { ...pending.actions![0]!, label: 'Retomar', resumes: { onChange: true } };

    // Act
    const dialog = open({ ...pending, actions: [resumed] }, 'Retomar');
    await waitFor(() => expect(yes().disabled).toBe(false));
    const shown = { yes: yes().textContent, base: dialog.textContent!.includes('Rama base'), said: dialog.textContent };
    fireEvent.click(yes());

    // Assert
    expect(shown).toMatchObject({ yes: 'Retomar', base: false });
    expect(shown.said).toContain('Lo retomas como');
    await waitFor(() => expect(sent.map(([path]) => path)).toEqual(['delegate-check', 'actions']));
  });

  it('doesn’t delegate it without the tracker’s answer, and asks again', async () => {
    // Arrange
    check = { status: 502, body: { error: 'No se pudo comprobar en el tracker que siga igual.' } };
    open();
    const again = await screen.findByRole('button', { name: 'Volver a intentar' });
    const failed = yes().disabled;

    // Act
    check = { status: 200, body: { stop: null, changed: [], now: NOW } };
    fireEvent.click(again);

    // Assert
    expect(failed).toBe(true);
    await waitFor(() => expect(yes().disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
