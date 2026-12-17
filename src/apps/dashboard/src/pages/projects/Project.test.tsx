// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage, testShell, testSnapshot } from '@apps/dashboard/src/test-shell.js';
import { ProjectRow } from '@apps/dashboard/src/shell/sidebar/ProjectRow.js';
import { S } from '@apps/dashboard/src/shell/state.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { Project } from './Project.js';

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
  readAt: new Date().toISOString(),
  issues: [
    issue(21, { state: 'Finalizada', open: false, done: true }),
    issue(22, {
      state: 'En curso',
      inRonin: true,
      changes: [{ url: 'https://github.com/acme/tienda/pull/48', number: 48, state: 'open', author: 'ronin-bot' }],
    }),
    issue(23),
  ],
};
const snap = () => testSnapshot({ projects: [PROJECT] } as unknown as Partial<Snapshot>);

afterEach(() => {
  cleanup();
  resetShell();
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
    // The first cell says its last two columns too, which a phone doesn't show.
    expect(rows).toEqual([
      ['Issue cerrado como completadoPaso 21SAN-21 · sin delegar', 'Finalizada', 'sin pull request', 'sin delegar'],
      ['Issue abiertoPaso 22SAN-22 · #48 · delegado', 'En curso', 'Pull request abierto#48 de ronin-bot', 'delegado'],
      ['Issue abiertoPaso 23SAN-23 · sin delegar', 'Por hacer', 'sin pull request', 'sin delegar'],
    ]);
    expect(document.querySelector('.proj-t .only-m')?.textContent).toBe(' · sin delegar');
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
