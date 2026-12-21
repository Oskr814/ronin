// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { capabilitiesOfRepo, itemOf } from './items.js';
import { S, type Item } from './store.js';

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

  it("gives a slice's issue in another tracker, opened from its work, its PR's preview", () => {
    const sliceIssue = {
      id: 'northwind/ENG-12',
      repo: REPO,
      key: 'ENG-12',
      kind: 'issue',
      title: 'ENG-12',
      status: 'open',
      runs: 0,
      listed: false,
    } as unknown as Item;
    const work = {
      id: `${REPO}#590`,
      repo: REPO,
      kind: 'issue',
      slices: [{ index: 0, title: 'Parte', prNumber: 601, status: 'open', issue: { id: sliceIssue.id, key: 'ENG-12', url: null } }],
    };
    S.extra = { [sliceIssue.id]: sliceIssue };
    const snap = { items: [work], previews: [preview] } as unknown as Snapshot;

    const item = itemOf(snap, sliceIssue.id);

    expect(item?.preview).toEqual(preview);
    expect(itemOf(snap, sliceIssue.id)).toBe(item);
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
