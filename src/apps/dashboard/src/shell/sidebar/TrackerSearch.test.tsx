// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  S: { extra: {} as Record<string, unknown>, sel: null as string | null, page: null, proj: null },
  select: vi.fn(),
  changed: vi.fn(),
  openProject: vi.fn(),
}));
vi.mock('../state.js', () => ({ api: vi.fn(), changed: state.changed, S: state.S, select: state.select, openProject: state.openProject }));

const { TrackerResults } = await import('./TrackerSearch.js');
type Group = Parameters<typeof TrackerResults>[0]['groups'][number];

const REPO = 'acme/tienda';
const hit = (n: number, fields: Partial<Group['hits'][number]> = {}) => ({
  item: `tienda/KAN-${n}`,
  key: `KAN-${n}`,
  title: `Caja ${n}`,
  url: `https://contoso.atlassian.net/browse/KAN-${n}`,
  open: true,
  state: 'En curso',
  assignee: null,
  inRonin: false,
  ...fields,
});
const group = (fields: Partial<Group> = {}): Group => ({ label: 'JIRA · KAN', tracker: 'JIRA', repo: REPO, hits: [], more: false, ...fields });
const props = { repo: REPO, first: true, waiting: false, retry: () => {}, shown: new Set<string>() };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.select.mockReset();
  state.S.extra = {};
});

// What a tracker's search found, under its repo in the sidebar (#501, step 3).
describe('TrackerResults', () => {
  it("lists what the tracker found that the sidebar doesn't, with its key, state and who it's assigned to", () => {
    // Arrange
    const found = group({ hits: [hit(31, { assignee: 'luis' }), hit(12)], more: true });

    // Act
    render(<TrackerResults {...props} groups={[found]} shown={new Set(['tienda/KAN-12'])} />);

    // Assert
    expect(screen.getByText('En JIRA · KAN')).toBeTruthy();
    expect([...document.querySelectorAll('.item.trk')].map((b) => b.textContent)).toEqual(['Caja 31KAN-31, sin importar, En curso, asignado a luis']);
    expect(screen.getByText('Hay más: escribe algo más preciso.')).toBeTruthy();
  });

  it("opens its page, also a closed one ronin never had, and marks what isn't imported (#1292)", () => {
    // Arrange
    const hits = [hit(31), hit(5, { open: false, state: 'Finalizada' }), hit(6, { inRonin: true })];
    render(<TrackerResults {...props} groups={[group({ hits })]} />);

    // Act
    fireEvent.click(screen.getByText('Caja 31'));
    fireEvent.click(screen.getByText('Caja 5'));

    // Assert
    expect(state.select.mock.calls.map(([id]) => id)).toEqual(['tienda/KAN-31', 'tienda/KAN-5']);
    expect(state.S.extra['tienda/KAN-31']).toMatchObject({ repo: REPO, key: 'KAN-31', title: 'Caja 31' });
    expect([...document.querySelectorAll('.item.trk')].map((row) => Boolean(row.querySelector('.noimp')))).toEqual([true, true, false]);
  });

  it('lists the projects it found first, with what its tracker calls them, and opens one', () => {
    // Arrange
    const epic = {
      id: 'project:7',
      kind: 'epic',
      term: { one: 'épico', many: 'épicos', article: 'el' as const, prefix: '' },
      key: 'KAN-20',
      title: 'Pagos en línea',
      state: 'En curso',
      open: true,
      total: 5,
      done: 2,
    };
    render(<TrackerResults {...props} groups={[group({ hits: [hit(31)], projects: [epic] })]} />);

    // Act
    fireEvent.click(screen.getByText('Pagos en línea'));

    // Assert
    expect([...document.querySelectorAll('.item.trk')].map((b) => b.textContent)).toEqual([
      'ÉpicoPagos en líneaÉpico · KAN-20, En curso, 5 issues',
      'Caja 31KAN-31, sin importar, En curso, sin asignar',
    ]);
    expect(state.openProject).toHaveBeenCalledWith('project:7');
  });

  it('says it is asking, and when the tracker failed offers to try again', () => {
    // Arrange
    const retry = vi.fn();

    // Act
    const asking = render(<TrackerResults {...props} groups={[]} waiting />);
    const waitingLine = asking.container.textContent;
    cleanup();
    render(<TrackerResults {...props} groups={[group({ failed: true })]} retry={retry} />);
    fireEvent.click(screen.getByText('Volver a intentar'));

    // Assert
    expect(waitingLine).toBe('Buscando…');
    expect(screen.getByText(/No se pudo buscar en JIRA/)).toBeTruthy();
    expect(retry).toHaveBeenCalled();
  });
});
