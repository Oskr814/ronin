// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemRun } from '@apps/dashboard/src/api.js';
import { nextRead, runFilesKey, type RunFile } from '@apps/dashboard/src/lib/run-files.js';
import { detailKey, queryClient, runsKey } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '../Item.js';
import { detail, itemRead } from '../test-view.js';
import { filesKey } from './model.js';

// Archivos while a run writes code (#1345). Invented data.

const ID = 'acme/tienda#41';
const going = { runId: 'r1', taskType: 'fix-issue' };
const run = (state: string, error?: string) =>
  ({ ...going, repo: 'acme/tienda', label: '', account: 'a', worktree: '/w', startedAt: '2026-12-23T10:00:00Z', state, steps: 3, error }) as ItemRun;
const file = (path: string, loose = false): RunFile => ({ path, status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+uno', loose });
const live = (files: RunFile[], taskType = 'fix-issue') => nextRead(undefined, { run: { ...going, taskType }, version: 'a', commits: 2, files });
const prFiles = (headSha: string, ...paths: string[]) => ({
  data: { pr: 42, author: 'ronin-bot', headSha, files: paths.map((p) => file(p)), threads: [] },
  viewed: [],
  review: null,
});

const show = (files: RunFile[], { pr = false, doc = 'files', taskType = 'fix-issue' } = {}) => {
  const read = itemRead({ detail: pr ? detail() : detail({ pr: undefined }), runs: [run('running')], doc, item: pr ? {} : { pr: undefined } });
  const data = [...read.data, [runFilesKey(ID), live(files, taskType)], ...(pr ? [[filesKey(ID), prFiles('a'.repeat(40), 'pr.ts')]] : [])] as typeof read.data;

  return showPage(<Item id={read.id} />, { shell: testShell(), snap: read.snap, data });
};
const end = (state: string, error?: string) =>
  act(async () => {
    queryClient.setQueryData(runsKey(ID), [run(state, error)]);
    queryClient.setQueryData(runFilesKey(ID), nextRead(queryClient.getQueryData(runFilesKey(ID)), { run: null }));
  });
const text = () => document.body.textContent ?? '';

beforeEach(() => {
  vi.stubGlobal(
    'EventSource',
    class {
      close() {}
      addEventListener() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  // What's read is what each test puts in the cache.
  vi.stubGlobal('fetch', () => new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

describe('Archivos while a run writes code', () => {
  it('shows what it has so far before there is a pull request, and says it is not finished', () => {
    // Act
    show([file('a.ts', true), file('b.ts')]);

    // Assert
    expect(screen.getByRole('tab', { name: /Archivos/ }).textContent).toBe('Archivos2');
    expect(text()).toContain('Lo que lleva la corrida');
    expect(text()).toContain('2 commits sin subir y cambios sin commit');
    expect(screen.getAllByText('sin commit')).toHaveLength(1);
  });

  it('says so when it has changed nothing yet, and when ronin is reviewing it', () => {
    // Act
    show([]);
    const empty = text();
    cleanup();
    show([file('a.ts')], { taskType: 'review-pr' });

    // Assert
    expect(empty).toContain('Todavía no cambió ningún archivo');
    expect(text()).toContain('La review interna está leyendo estos cambios');
  });

  it("switches between the pull request's and the run's", async () => {
    // Arrange
    show([file('live.ts')], { pr: true });
    const first = document.querySelector('[data-file="live.ts"]');

    // Act
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Pull request · 1/ })));

    // Assert
    expect(first).not.toBeNull();
    expect(document.querySelector('[data-file="live.ts"]')).toBeNull();
    expect(await screen.findByRole('button', { name: /Corrida en marcha · 1/ })).toBeTruthy();
  });

  it('keeps what it had when it ends, and goes to the pull request once it opens', async () => {
    // Arrange
    show([file('a.ts')]);

    // Act
    await end('ok');
    const ended = (await screen.findByText(/Esto es lo último que llevaba/)).textContent;
    await act(async () => {
      queryClient.setQueryData(filesKey(ID), prFiles('b'.repeat(40), 'a.ts'));
      queryClient.setQueryData(detailKey(ID), detail());
    });
    await screen.findByText(/Esto es lo que quedó en/);

    // Assert
    expect(ended).toContain('Todavía no hay pull request');
    expect(document.querySelector('[data-file="a.ts"]')).not.toBeNull();
  });

  it('says it was cancelled, with what it left', async () => {
    // Arrange
    show([file('a.ts')]);

    // Act
    await end('cancelled', 'La canceló ana-dev. Quedó sin subir: 2 commits.');
    await screen.findByText('La corrida se canceló sin abrir un pull request');

    // Assert
    expect(text()).toContain('Quedó sin subir: 2 commits.');
  });

  it('is one click away from the run', async () => {
    // Arrange
    show([file('a.ts')], { doc: 'corridas' });
    await act(async () => fireEvent.click(document.querySelector('.hist .hrow')!));

    // Act
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /1 archivo/ })));

    // Assert
    expect(document.querySelector('[data-file="a.ts"]')).not.toBeNull();
  });
});
