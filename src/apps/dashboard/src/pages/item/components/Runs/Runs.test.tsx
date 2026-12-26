// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { type ItemRun, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { commandsKey, runKey } from '@apps/dashboard/src/shell/state.js';
import { resetShell, showPage, testShell } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import { type ItemRead, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';

// Corridas: the list, the same for every run, and a run's transcript in it.

const NOW = Date.parse('2026-12-23T15:00:00');
const at = (min: number) => new Date(NOW - min * 60e3).toISOString();
const run = (runId: string, over: Partial<ItemRun> = {}) =>
  ({
    runId,
    repo: 'acme/tienda',
    taskType: 'implement-slice',
    label: '',
    account: 'cuenta-a',
    worktree: '/w/tienda-41',
    startedAt: at(60),
    endedAt: at(48),
    durationMs: 12 * 60e3,
    state: 'ok',
    steps: 4,
    skill: 'implement',
    ...over,
  }) as ItemRun;
const going = { endedAt: undefined, durationMs: undefined, state: 'running' } as const;
const group = 'preview:42:1';
const data = run('r2', { group, taskType: 'prepare-preview-data', skill: 'prepare-data', startedAt: at(4), ...going });
const manifest = run('r1', { group, taskType: 'preview-app-manifest', skill: 'app-manifest', startedAt: at(9), endedAt: at(7), durationMs: 2 * 60e3 });
const preview: ItemCommand = {
  id: '7',
  repo: 'acme/tienda',
  number: 42,
  workId: null,
  kind: 'preview',
  args: {},
  requestedBy: 'ana-dev',
  status: 'running',
  messages: [{ text: 'Preview en camino.', at: at(10) }],
  runId: 'r1',
  runIds: ['r1', 'r2'],
  stages: [
    { kind: 'app-up', text: 'Levantando la aplicación con el código de `a41c9e2`.', startedAt: at(10), endedAt: at(9), error: 'El paso `web` no arrancó' },
    { kind: 'app-up', text: 'Levantando la aplicación con el manifiesto ajustado.', startedAt: at(7), endedAt: at(4), error: null },
  ],
  error: null,
  createdAt: at(10),
  startedAt: at(10),
  finishedAt: null,
};
type Lines = Array<{ type: string; text?: string; name?: string; summary?: string }>;

function show(read: ItemRead, { commands = [], lines = {} }: { commands?: ItemCommand[]; lines?: Record<string, Lines> } = {}) {
  const shown = itemRead(read);
  const reads = (read.runs ?? []).map((r): [string[], unknown] => [runKey(r.runId), { runId: r.runId, summary: r, lines: lines[r.runId] ?? [], from: 0 }]);
  const view = showPage(<Item id={shown.id} />, {
    shell: testShell(),
    snap: shown.snap,
    data: [...shown.data, ...reads, [commandsKey(shown.id), commands]],
  });

  return { ...view, id: shown.id };
}
const rows = (container: HTMLElement) => [...container.querySelectorAll('.hist .hrow')];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'EventSource',
    class {
      close() {}
      addEventListener() {}
    },
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the list of runs', () => {
  it('says the same of each: what it was, how it ended if not well, when and how long', () => {
    const failed = run('r0', { taskType: 'review-pr', state: 'error', error: 'El modelo no respondió', startedAt: at(24 * 60) });

    const { container } = show({ doc: 'corridas', runs: [run('r1'), failed] });

    expect(rows(container).map((row) => row.textContent)).toEqual([expect.stringMatching(/14:00 · 12 min$/), expect.stringMatching(/fall.*15:00 · 12 min$/)]);
    expect(rows(container)[0]!.querySelector('.st')).toBeNull();
    expect([...container.querySelectorAll('.hist h3')].map((h) => h.textContent)).toEqual(['Hoy', 'Ayer']);
    expect(container.querySelector('.hist')?.textContent).not.toContain('cuenta-a');
  });

  it('lists a preview once, going on, without its answers, and leaves out what used no agent', () => {
    const stop: ItemCommand = { ...preview, id: '8', kind: 'preview-stop', status: 'done', runId: null, runIds: [], stages: [] };

    const { container } = show({ doc: 'corridas', runs: [data, manifest] }, { commands: [stop, preview] });

    expect(rows(container)).toHaveLength(1);
    expect(rows(container)[0]!.textContent).toMatch(/^Preview.*en curso/);
    expect(container.querySelector('.hist .cmd')).toBeNull();
  });

  it('says a preview goes on between an agent and the next, and that it failed though its agents did well', () => {
    const { container } = show({ doc: 'corridas', runs: [manifest] }, { commands: [preview] });
    const between = rows(container)[0]!.textContent;
    cleanup();
    resetShell();
    const over = { ...preview, status: 'failed' as const, error: 'No levantó', finishedAt: at(1) };

    const { container: after } = show({ doc: 'corridas', runs: [manifest] }, { commands: [over] });

    expect(between).toContain('en curso');
    expect(rows(after)[0]!.querySelector('.st.crit')).not.toBeNull();
    expect(rows(after)[0]!.textContent).toMatch(/9 min$/);
  });
});

describe("a run's transcript", () => {
  it('opens in its tab, under the head, with its skill, and goes back to the list', () => {
    const { container } = show({ doc: 'corridas', runs: [run('r1')] }, { lines: { r1: [{ type: 'text', text: 'Busco el total.' }] } });

    fireEvent.click(rows(container)[0]!);
    const tab = container.querySelector('.doctab[aria-selected="true"]')?.textContent;
    const skill = container.querySelector('.tx-head .skill-tag')?.textContent;
    const said = container.querySelector('.tx')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: '← Corridas' }));

    expect(tab).toMatch(/^Corridas/);
    expect(container.querySelector('.head')).not.toBeNull();
    expect(skill).toBe('implement');
    expect(said).toContain('Busco el total.');
    expect(rows(container)).toHaveLength(1);
  });

  it("reads a preview whole: each part under its bar, in order, with its skill if an agent's", () => {
    const { container, id } = show(
      { doc: 'corridas', runs: [data, manifest] },
      { commands: [preview], lines: { r1: [{ type: 'text', text: 'Cambio el puerto.' }], r2: [{ type: 'text', text: 'Creo los pedidos.' }] } },
    );

    fireEvent.click(rows(container)[0]!);
    const parts = [...container.querySelectorAll('.tx-part')];

    expect(id).toBe('acme/tienda#41');
    expect(parts.map((part) => [part.querySelector('h3')?.textContent, part.querySelector('.skill-tag')?.textContent])).toEqual([
      ['Levantar la aplicación', undefined],
      ['Ajustar el arranque', 'app-manifest'],
      ['Levantar la aplicación', undefined],
      ['Datos de preview', 'prepare-data'],
    ]);
    expect(parts[0]!.querySelector('.out')?.textContent).toContain('no arrancó');
    expect(parts.map((part) => part.classList.contains('on'))).toEqual([false, false, false, true]);
    expect(parts[3]!.textContent).toContain('Creo los pedidos.');
  });

  it('writes paths from the checkout and code as code, without the answer that is for ronin to read', () => {
    const lines = [
      { type: 'text', text: 'Leo `/w/tienda-41/src/total.ts`.' },
      { type: 'tool', name: 'Read', summary: '/w/tienda-41/src/total.ts' },
      { type: 'text', text: '{"ok": true}' },
    ];
    const { container } = show({ doc: 'corridas', runs: [run('r1')] }, { lines: { r1: lines } });

    fireEvent.click(rows(container)[0]!);

    expect(container.querySelector('.tx .say code')?.textContent).toBe('src/total.ts');
    expect(container.querySelector('.tx .step .arg')?.textContent).toBe('src/total.ts');
    expect(container.querySelector('.tx')?.textContent).not.toContain('"ok"');
  });

  it('gives way to the tab chosen', () => {
    const { container } = show({ doc: 'corridas', runs: [run('r1')] });
    fireEvent.click(rows(container)[0]!);

    fireEvent.click(screen.getByRole('tab', { name: /^Issue/ }));

    expect(container.querySelector('.tx-head')).toBeNull();
  });
});

it('opens a run from anywhere on the item in Corridas', async () => {
  const { container, id } = show({ doc: 'issue', runs: [run('r1')] });

  await vi.waitFor(() => showRun(id, 0, 'tx'));

  await vi.waitFor(() => expect(container.querySelector('.tx-head h2')).not.toBeNull());
  expect(container.querySelector('.doctab[aria-selected="true"]')?.textContent).toMatch(/^Corridas/);
});
