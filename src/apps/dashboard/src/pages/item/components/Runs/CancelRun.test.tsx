// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import { detail, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';

// Cancelar la corrida (#1192), where the run is watched: its transcript and
// the Corridas tab. Invented data.

const run = {
  runId: 'r1',
  repo: 'acme/tienda',
  taskType: 'fix-issue',
  label: '',
  account: 'a',
  worktree: '/w',
  startedAt: '2026-12-23T10:00:00Z',
  state: 'running' as const,
  steps: 3,
};
const cancel = {
  id: 'cancel-run' as const,
  label: 'Cancelar la corrida',
  place: 'menu' as const,
  confirm: true,
  command: 'cancelar la corrida',
  help: 'Corta ahora al agente.',
  preview: '',
  target: 42,
  runs: ['r1'],
  text: { required: false, label: 'Motivo (opcional)', placeholder: '' },
};
const posts: unknown[] = [];

const show = (over: Parameters<typeof itemRead>[0]) => {
  const shown = itemRead({ item: { status: 'running' }, detail: detail({ actions: [cancel] }), ...over });

  return showPage(<Item id={shown.id} />, { shell: testShell(), snap: shown.snap, data: shown.data });
};
// The one of the runs; the head has its own, in Acciones when there's more.
const button = () => document.querySelector<HTMLButtonElement>('.run-cancel');

beforeEach(() => {
  posts.length = 0;
  vi.stubGlobal(
    'EventSource',
    class {
      close() {}
      addEventListener() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push(JSON.parse(String(init.body)));

      return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('cancelling a run where it is watched', () => {
  it('asks before it does, saying that the work stays paused, and sends why', async () => {
    // Arrange
    const { container } = show({ runs: [run], run: { runId: 'r1', summary: run, lines: [{ type: 'text', text: 'Busco el total.' }] } });
    fireEvent.click(container.querySelector('.head .run-l')!);

    // Act
    fireEvent.click(button()!);
    const dialog = within(document.querySelector<HTMLElement>('[role="dialog"]')!);
    const said = document.querySelector('[role="dialog"]')!.textContent;
    const leave = dialog.queryByRole('button', { name: 'Volver' });
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'va por otro camino' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar la corrida' }));

    // Assert
    expect(leave).not.toBeNull();
    expect(said).toContain('el trabajo queda pausado hasta que alguien lo reanude');
    await waitFor(() => expect(posts).toEqual([{ action: 'cancel-run', text: 'va por otro camino' }]));
  });

  it("is in Corridas too, and not on a run the action doesn't cut", () => {
    show({ doc: 'corridas', runs: [run], run: { runId: 'r1', summary: run, lines: [] } });
    fireEvent.click(document.querySelector('.hist .hrow')!);
    const own = button();
    cleanup();
    resetShell();
    show({ doc: 'corridas', runs: [{ ...run, runId: 'r2', taskType: 'prepare-preview-data' }] });
    fireEvent.click(document.querySelector('.hist .hrow')!);

    expect(own).not.toBeNull();
    expect(button()).toBeNull();
  });

  it('says who cancelled one and what it left', () => {
    const ended = {
      ...run,
      state: 'cancelled' as const,
      endedAt: '2026-12-23T10:05:00Z',
      durationMs: 1,
      error: 'La canceló ana-dev. Quedó sin subir: 2 commits.',
    };
    const { container } = show({ runs: [ended], run: { runId: 'r1', summary: ended, lines: [] } });

    fireEvent.click(screen.getByRole('tab', { name: /^Corridas/ }));
    fireEvent.click(container.querySelector('.hist .hrow')!);

    expect(document.body.textContent).toContain('Cancelada. La canceló ana-dev. Quedó sin subir: 2 commits.');
  });
});
