// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { ProjectRow } from '@apps/dashboard/src/shell/sidebar/ProjectRow.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { Project } from './Project.js';
import { projectOfItem } from '@apps/dashboard/src/lib/projects.js';

// A tracker's project (#954): its row in the sidebar, with its issues under
// it, and its page.

const REPO = 'acme/tienda';
const issue = (n: number, fields: Record<string, unknown> = {}) => ({
  item: `tienda/SAN-${n}`,
  key: `SAN-${n}`,
  title: `Paso ${n}`,
  url: `https://northwind.atlassian.net/browse/SAN-${n}`,
  state: 'Por hacer',
  open: true,
  done: false,
  inRonin: false,
  delegated: false,
  repo: null,
  assignee: null as string | null,
  started: false,
  now: null,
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
  url: 'https://northwind.atlassian.net/browse/SAN-20',
  state: 'En curso',
  open: true,
  followed: false,
  finished: false,
  readAt: new Date().toISOString(),
  issues: [
    issue(21, { state: 'Finalizada', open: false, done: true }),
    issue(22, {
      state: 'En curso',
      started: true,
      inRonin: true,
      delegated: true,
      assignee: 'Ana Torres',
      changes: [{ url: 'https://github.com/acme/tienda/pull/48', number: 48, state: 'open', author: 'ronin-bot' }],
    }),
    issue(23),
  ],
  specs: [] as unknown[],
  slots: 3,
  order: null as unknown,
};
// The project made for a spec (#1141): its parts are its issues, and the spec's own issue isn't one.
const SPEC_PROJECT = {
  ...PROJECT,
  id: 'project:5',
  kind: 'project',
  key: null,
  title: 'Checkout en un paso',
  issues: [issue(31, { state: 'Done', open: false, done: true, inRonin: true }), issue(32, { inRonin: true })],
  specs: [{ item: 'tienda/SAN-30', key: 'SAN-30', title: 'Checkout en un paso' }],
};
const snap = () => testSnapshot({ projects: [PROJECT] } as unknown as Partial<Snapshot>);

afterEach(() => {
  cleanup();
  resetShell();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('ProjectRow', () => {
  it('shows its title, how many of its issues are done and, under it, each issue with its open change', () => {
    // Arrange
    const project = PROJECT as unknown as Snapshot['projects'][number];

    // Act
    showPage(<ProjectRow project={project} />, { snap: snap() });

    // Assert
    expect(document.querySelector('.item.proj .t')?.textContent).toBe('Pagos en línea');
    expect(document.querySelector('.item.proj .ring-c')?.textContent).toBe('1 / 3');
    expect(document.querySelector('.item.proj .ring-c')?.getAttribute('title')).toBe('1 de 3 completados');
    expect([...document.querySelectorAll('.proj-kids .kid')].map((k) => k.textContent)).toEqual([
      'Issue cerrado como completadoSAN-21 · Paso 21',
      'Pull request abiertoSAN-22 · Paso 22#48',
      'Issue abiertoSAN-23 · Paso 23—',
    ]);
  });

  it('opens its page, and an issue of it on its own', async () => {
    // Arrange
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const project = PROJECT as unknown as Snapshot['projects'][number];
    showPage(<ProjectRow project={project} />, { snap: snap() });

    // Act
    fireEvent.click(screen.getByText('Pagos en línea'));
    const page = [S.page, S.proj];
    fireEvent.click(screen.getByText('SAN-23 · Paso 23'));

    // Assert
    expect(page).toEqual(['proyecto', 'project:4']);
    await waitFor(() => expect(S.sel).toBe('tienda/SAN-23'));
    expect(S.extra['tienda/SAN-23']).toMatchObject({ repo: 'acme/tienda', title: 'Paso 23' });
  });

  it('folds to its row without opening its page, remembers it, and unfolds', () => {
    // Arrange
    const project = PROJECT as unknown as Snapshot['projects'][number];
    const page = S.page;
    const view = showPage(<ProjectRow project={project} />, { snap: snap() });
    const kids = () => document.querySelectorAll('.proj-kids .kid').length;
    const click = (label: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: label }));
      view.unmount();
      cleanup();
      showPage(<ProjectRow project={project} />, { snap: snap() });
    };

    // Act
    click(/^Ocultar los issues de/);
    const folded = [kids(), localStorage.getItem('ronin-folded-projects'), document.querySelector('.proj-fold')?.getAttribute('aria-expanded')];
    click(/^Mostrar los issues de/);

    // Assert
    expect(folded).toEqual([0, '["project:4"]', 'false']);
    expect(document.querySelector('.item.proj')).toBeTruthy();
    expect(kids()).toBe(3);
    expect(localStorage.getItem('ronin-folded-projects')).toBe('[]');
    expect(S.page).toBe(page);
  });

  it('folded, shows only the issues a search finds', () => {
    // Arrange
    const project = PROJECT as unknown as Snapshot['projects'][number];
    S.folded = ['project:4'];
    S.q = 'san-23';

    // Act
    showPage(<ProjectRow project={project} />, { snap: snap() });

    // Assert
    expect([...document.querySelectorAll('.proj-kids .kid')].map((k) => k.getAttribute('data-id'))).toEqual(['tienda/SAN-23']);
  });
});

describe('a spec’s project', () => {
  it('counts its parts, not the spec’s issue, which isn’t one of its rows but still finds the project', async () => {
    // Arrange
    const project = SPEC_PROJECT as unknown as Snapshot['projects'][number];
    const spec = { id: 'tienda/SAN-30', repo: REPO, key: 'SAN-30', kind: 'issue', title: 'Checkout en un paso', status: 'waiting', runs: 0, listed: true };

    // Act
    showPage(<ProjectRow project={project} />, { snap: testSnapshot({ projects: [project], items: [spec] } as unknown as Partial<Snapshot>) });

    // Assert
    expect(document.querySelector('.item.proj .ring-c')?.getAttribute('title')).toBe('1 de 2 completados');
    expect([...document.querySelectorAll('.proj-kids .kid')].map((k) => k.getAttribute('data-id'))).toEqual(['tienda/SAN-31', 'tienda/SAN-32']);
    expect(projectOfItem(S.snap, 'tienda/SAN-30')?.id).toBe('project:5');
  });

  it('goes from its page to the spec’s issue', async () => {
    // Arrange
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    showPage(<Project id="project:5" />, {
      snap: testSnapshot({ projects: [SPEC_PROJECT] } as unknown as Partial<Snapshot>),
      data: [[['project', 'project:5'], { ...SPEC_PROJECT, body: '' }]],
    });

    // Act
    fireEvent.click(await screen.findByText('del spec SAN-30'));

    // Assert
    expect(document.querySelector('.head .state')?.textContent).toContain('1 / 2 completados');
    await waitFor(() => expect(S.sel).toBe('tienda/SAN-30'));
  });
});

describe('Project', () => {
  it('says what it is in its tracker, how much is done and, by issue, its state, its changes and what ronin does', async () => {
    // Arrange
    const shell = testShell();

    // Act
    showPage(<Project id="project:4" />, { shell, snap: snap(), data: [[['project', 'project:4'], { ...PROJECT, body: 'Cobrar con tarjeta.' }]] });

    // Assert
    expect(await screen.findByText('acme/tienda · Épico de JIRA')).toBeTruthy();
    expect(document.querySelector('.head .state')?.textContent).toContain('1 / 3 completados');
    expect(document.querySelector('.head .state')?.textContent).toContain('1 con pull request abierto');
    const rows = [...document.querySelectorAll('.proj-t tbody tr')].map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent));
    // The last ones are said under the title too, for a phone.
    expect(rows).toEqual([
      ['', 'Issue cerrado como completadoSAN-21', 'Paso 21SAN-21', 'Sin asignar', 'FinalizadaSin asignar'],
      ['', 'Issue abiertoSAN-22', 'Paso 22SAN-22Pull request abierto#48', 'ATAna Torres', 'En cursoATAna Torres'],
      ['', 'Issue abiertoSAN-23', 'Paso 23SAN-23', 'Sin asignar', 'Por hacerSin asignar'],
    ]);
  });

  it('shows its description in its own tab', async () => {
    // Arrange
    showPage(<Project id="project:4" />, { snap: snap(), data: [[['project', 'project:4'], { ...PROJECT, body: 'Cobrar con tarjeta.' }]] });

    // Act
    fireEvent.click(await screen.findByRole('tab', { name: 'Épico' }));

    // Assert
    expect(screen.getByText('Cobrar con tarjeta.')).toBeTruthy();
    expect(screen.getByText('SAN-20 en JIRA ↗')).toBeTruthy();
  });
});
