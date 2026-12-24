// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The projects in the sidebar and in its rail (#1352): one finished is only
// in Siguiendo, and its issues aren't rows of the repo.
const REPO = 'northwind/shoppingcart';
const project = (n: number, title: string, finished: boolean) => ({
  id: `project:${n}`,
  tracker: 'jira',
  trackerName: 'JIRA',
  term: { one: 'épico', many: 'épicos' },
  kind: 'epic',
  key: `SAN-${n}`,
  title,
  url: '',
  stateName: 'En curso',
  open: true,
  repo: REPO,
  followed: finished,
  finished,
  issues: [
    { key: `SAN-${n + 1}`, item: `tienda/SAN-${n + 1}`, title: `Issue de ${title}`, url: '', done: finished, open: !finished, changes: [], inRonin: true },
  ],
  specs: [],
});
const SNAP = {
  me: 'ana',
  access: { admin: true, repos: [] },
  ronin: 'ronin-bot',
  pedidos: [],
  pedidosTotal: 0,
  reunionesPorRevisar: 0,
  repos: [REPO],
  runner: { slots: { used: 0, limit: 4, repos: [] }, queue: [], tick: { slow: [] }, host: null },
  usage: [],
  items: [],
  projects: [project(20, 'Checkout en un paso', true), project(30, 'Envíos', false)],
  previews: [],
  github: [],
  apps: {},
  linear: [],
};
const FOLLOWS = { follows: [{ item: 'project:20', kind: 'project', repo: REPO, title: 'Checkout en un paso' }] };

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://x').pathname;
      const body = path === '/api/snapshot' ? SNAP : path === '/api/follows' ? FOLLOWS : {};

      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  history.replaceState(null, '', '/');
  const { Shell } = await import('../Shell.js');
  const { queryClient } = await import('../state.js');
  render(
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.querySelector('#shell:not([hidden])')).not.toBeNull());
}

describe('a finished project in the sidebar (#1352)', () => {
  it('is in Siguiendo and not in its repo', async () => {
    // Act
    await open();

    // Assert
    await screen.findByText('Siguiendo');
    const rows = [...document.querySelectorAll<HTMLElement>('#tree .item.proj')].map((row) => row.dataset.id);
    expect(rows).toEqual(['project:20', 'project:30']);
    expect(document.querySelectorAll('#tree .follow-row [data-id="project:20"]')).toHaveLength(1);
  });

  it('is not in the folded one', async () => {
    // Arrange
    localStorage.setItem('ronin-rail', '1');

    // Act
    await open();

    // Assert
    const rail = within(document.querySelector<HTMLElement>('.rail-col')!);
    expect(rail.getByRole('button', { name: 'Envíos' })).toBeTruthy();
    expect(rail.queryByRole('button', { name: 'Checkout en un paso' })).toBeNull();
  });
});
