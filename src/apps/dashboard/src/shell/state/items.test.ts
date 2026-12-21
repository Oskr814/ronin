// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { capabilitiesOfRepo, itemOf, knowItem, withPagePreview } from './items.js';
import { S, SNAPSHOT_KEY, queryClient, type Item } from './store.js';

// A slice's PR opened on its own page (openSlice) is an item of S.extra, not
// of the snapshot: its preview comes from the snapshot's previews. Invented repo.
const REPO = 'northwind/shoppingcart';
const slicePr = { id: `${REPO}#601`, repo: REPO, number: 601, kind: 'pr', title: '#601', status: 'open', runs: 0, listed: false } as unknown as Item;
const preview = { repo: REPO, prNumber: 601, appName: 'web', url: 'https://previews.example.com:20001', sha: 'b8e3781' };
const snapWith = (previews: unknown[]) => ({ items: [], previews }) as unknown as Snapshot;

beforeEach(() => {
  S.extra = { [slicePr.id]: slicePr };
});

describe('itemOf', () => {
  it("gives a slice's PR, opened by its number, the preview the snapshot has for it", () => {
    const snap = snapWith([preview]);

    const item = itemOf(snap, slicePr.id);

    expect(item?.preview).toEqual(preview);
    expect(itemOf(snap, slicePr.id)).toBe(item);
  });

  it("leaves it without one when the preview is another PR's or another repo's", () => {
    const snap = snapWith([
      { ...preview, prNumber: 600 },
      { ...preview, repo: 'contoso/contoso' },
    ]);

    expect(itemOf(snap, slicePr.id)).toBe(slicePr);
  });
});

// A part's tracker issue (#1002), opened from its project: the snapshot
// doesn't list it, and its page reads its PR. Invented key.
const partIssue = {
  id: 'tienda/PROJ-12',
  repo: REPO,
  key: 'PROJ-12',
  kind: 'issue',
  title: 'PROJ-12',
  status: 'open',
  runs: 0,
  listed: false,
} as unknown as Item;

describe('withPagePreview', () => {
  it("gives a part's issue the preview of the PR its page read", () => {
    // Arrange
    const snap = snapWith([preview]);

    // Act
    const item = withPagePreview(partIssue, snap, 601);

    // Assert
    expect(item.preview).toEqual(preview);
    expect(item.id).toBe(partIssue.id);
    expect(withPagePreview(partIssue, snap, 601)).toBe(item);
  });

  it('leaves it as it is without a PR read, without a preview of that PR, or with its own', () => {
    // Arrange
    const snap = snapWith([{ ...preview, prNumber: 600 }]);
    const own = { ...partIssue, preview: { ...preview, prNumber: 599 } } as unknown as Item;

    // Act
    const unread = withPagePreview(partIssue, snap, undefined);
    const other = withPagePreview(partIssue, snap, 601);
    const kept = withPagePreview(own, snapWith([preview]), 601);

    // Assert
    expect(unread).toBe(partIssue);
    expect(other).toBe(partIssue);
    expect(kept).toBe(own);
  });
});

// A part's tracker issue opened by a link: the sidebar's workspace has
// other repos before its own (alphabetical), and the snapshot knows which
// one it's in. Invented repos and keys.
describe('knowItem', () => {
  const OTHER = 'northwind/backoffice';
  const workspaces = { current: 'tienda', list: [{ slug: 'tienda', name: 'Tienda', repos: [OTHER, REPO] }] };
  const slice = { title: 'Parte 2', status: 'in_review', prNumber: 601, issue: { id: 'tienda/PROJ-13', key: 'PROJ-13', url: '' } };

  beforeEach(() => {
    S.extra = {};
  });

  it("places a part's issue in its spec's repo, from the snapshot's items", () => {
    // Arrange
    queryClient.setQueryData(SNAPSHOT_KEY, {
      items: [{ id: `${REPO}#600`, repo: REPO, slices: [slice] }],
      projects: [],
      previews: [preview],
      repos: [OTHER, REPO],
      workspaces,
    } as unknown as Snapshot);

    // Act
    knowItem('tienda/PROJ-13', 'issue');

    // Assert
    expect(S.extra['tienda/PROJ-13']?.repo).toBe(REPO);
    expect(withPagePreview(S.extra['tienda/PROJ-13']!, S.snap, 601).preview).toEqual(preview);
  });

  it("places a project's issue in its project's repo", () => {
    // Arrange
    const project = { repo: REPO, issues: [{ item: 'tienda/PROJ-14' }], specs: [{ item: 'tienda/PROJ-10' }] };
    queryClient.setQueryData(SNAPSHOT_KEY, { items: [], projects: [project], previews: [], repos: [OTHER, REPO], workspaces } as unknown as Snapshot);

    // Act
    knowItem('tienda/PROJ-14', 'issue');
    knowItem('tienda/PROJ-10', 'issue');

    // Assert
    expect(S.extra['tienda/PROJ-14']?.repo).toBe(REPO);
    expect(S.extra['tienda/PROJ-10']?.repo).toBe(REPO);
  });

  it("keeps the repo it's given, and without one known, its workspace's first", () => {
    // Arrange
    queryClient.setQueryData(SNAPSHOT_KEY, { items: [], projects: [], previews: [], repos: [OTHER, REPO], workspaces } as unknown as Snapshot);

    // Act
    knowItem('tienda/PROJ-15', 'issue', REPO);
    knowItem('tienda/PROJ-16', 'issue');

    // Assert
    expect(S.extra['tienda/PROJ-15']?.repo).toBe(REPO);
    expect(S.extra['tienda/PROJ-16']?.repo).toBe(OTHER);
  });
});

describe('capabilitiesOfRepo', () => {
  it("gives what the repo's code integration can do, and nothing said for a repo the snapshot doesn't name", () => {
    const snap = { items: [], previews: [], capabilities: { [REPO]: { pendingReview: false, viewedFiles: false } } } as unknown as Snapshot;

    const known = capabilitiesOfRepo(REPO, snap);
    const unknown = capabilitiesOfRepo('contoso/contoso', snap);

    expect(known).toEqual({ pendingReview: false, viewedFiles: false });
    expect(unknown).toEqual({});
  });
});
