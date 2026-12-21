import { describe, expect, it } from 'vitest';
import type { ItemDetail, Snapshot } from '../api.js';
import { docTabsOf } from './item.js';

// An issue's tabs with the changes linked by hand (#956): one per change
// open or merged, and from the fourth, a single tab with the list.

const ISSUE = { id: 'tienda/APP-123', kind: 'issue', repo: 'northwind/shoppingcart' } as Snapshot['items'][number];
const linked = (...numbers: Array<[number, 'open' | 'merged' | 'closed']>) => numbers.map(([number, state]) => ({ number, url: '', state }));
const detail = (list: ReturnType<typeof linked>) => ({ issue: { number: 123 }, pr: { number: list[0].number }, linked: list }) as unknown as ItemDetail;

describe('docTabsOf', () => {
  it('gives each linked change open or merged its tab, next to the one the page opens on', () => {
    const d = detail(linked([212, 'open'], [190, 'merged'], [150, 'closed']));

    const tabs = docTabsOf(ISSUE, d, false);

    expect(tabs.map(([k]) => k)).toEqual(['pr', 'pr:190', 'issue', 'files', 'corridas']);
    expect(tabs[1][1]).toBe('Pull request #190');
  });

  it('from the fourth, lists them in a single tab', () => {
    const d = detail(linked([212, 'open'], [213, 'open'], [214, 'open'], [190, 'merged']));

    const tabs = docTabsOf(ISSUE, d, false);

    expect(tabs).toEqual([
      ['prs', 'Pull requests'],
      ['issue', 'Issue'],
      ['files', 'Archivos'],
      ['corridas', 'Corridas'],
    ]);
  });

  it('leaves out the Issue tab when there is neither an issue nor a work to show (#1001)', () => {
    const d = { pr: { number: 212 } } as unknown as ItemDetail;

    const tabs = docTabsOf(ISSUE, d, false);

    expect(tabs.map(([k]) => k)).toEqual(['pr', 'files', 'corridas']);
  });
});

// An issue with a spec opens on its draft (#1086).
describe('docTabsOf, with a spec', () => {
  it('opens on Spec while it goes on, before it has a pull request', () => {
    const item = { ...ISSUE, spec: { id: 's1', working: false } } as Snapshot['items'][number];
    const d = { issue: { number: 123 }, spec: { id: 's1', status: 'open', outcome: null } } as unknown as ItemDetail;

    const tabs = docTabsOf(item, d, false);

    expect(tabs.map(([k]) => k)).toEqual(['spec', 'issue', 'files', 'corridas']);
  });

  it('keeps it first once approved, with the pull requests of its slices', () => {
    const d = { issue: { number: 123 }, pr: { number: 212 }, spec: { id: 's1', status: 'closed', outcome: 'merged' } } as unknown as ItemDetail;

    const tabs = docTabsOf(ISSUE, d, false);

    expect(tabs.map(([k]) => k)).toEqual(['spec', 'pr', 'issue', 'files', 'corridas']);
  });

  it("leaves its parts' pull requests and files to each part's page when it has two or more (#1231)", () => {
    // Arrange
    const slices = [
      { index: 0, title: 'Modelo', prNumber: 211, status: 'merged' },
      { index: 1, title: 'Endpoint', prNumber: 212, status: 'open' },
    ];
    const item = { ...ISSUE, slices } as unknown as Snapshot['items'][number];
    const d = { issue: { number: 123 }, pr: { number: 212 }, spec: { id: 's1', status: 'closed', outcome: 'merged' } } as unknown as ItemDetail;

    // Act
    const tabs = docTabsOf(item, d, false);

    // Assert
    expect(tabs.map(([k]) => k)).toEqual(['spec', 'issue', 'corridas']);
  });

  it("is the spec's page when it's in ronin (#1141): its text, its files and its runs, also with its parts (#1231)", () => {
    // Arrange
    const slices = [
      { index: 0, title: 'Modelo', prNumber: 211, status: 'merged' },
      { index: 1, title: 'Endpoint', prNumber: 212, status: 'open' },
    ];
    const item = { ...ISSUE, slices } as unknown as Snapshot['items'][number];
    const d = { issue: { number: 123 }, pr: { number: 212 }, spec: { id: 's1', status: 'closed', outcome: 'merged', local: true } } as unknown as ItemDetail;

    // Act
    const tabs = docTabsOf(item, d, false);

    // Assert
    expect(tabs.map(([k]) => k)).toEqual(['spec', 'files', 'corridas']);
  });

  it("keeps its one part's pull request on the spec's page, to review it there", () => {
    // Arrange
    const item = { ...ISSUE, slices: [{ index: 0, title: 'Todo', prNumber: 212, status: 'open' }] } as unknown as Snapshot['items'][number];
    const d = { issue: { number: 123 }, pr: { number: 212 }, spec: { id: 's1', status: 'closed', outcome: 'merged', local: true } } as unknown as ItemDetail;

    // Act
    const tabs = docTabsOf(item, d, false);

    // Assert
    expect(tabs.map(([k]) => k)).toEqual(['spec', 'pr', 'issue', 'files', 'corridas']);
  });

  it('has none for a stopped one: its draft was deleted', () => {
    const d = { issue: { number: 123 }, spec: { id: 's1', status: 'closed', outcome: 'stopped' } } as unknown as ItemDetail;

    const tabs = docTabsOf(ISSUE, d, false);

    expect(tabs.map(([k]) => k)).toEqual(['issue', 'corridas']);
  });
});
