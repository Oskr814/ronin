import { describe, expect, it } from 'vitest';
import { resolveItem } from '@apps/api/dashboard/items/detail.js';
import type { IssueView, OpenPr, RepoGithub, WorkSlice } from '@apps/api/dashboard/items/types.js';
import { placeOf } from '../place.js';

// Which conversation each item opens, from what the repo's read says of it.

const REPO = 'northwind/shoppingcart';

const pr = (number: number, headRefName: string): OpenPr => ({
  number,
  headRefName,
  title: `PR ${number}`,
  url: '',
  author: 'ronin',
  isDraft: false,
  baseRefName: 'main',
  reviewDecision: '',
  checks: [],
});

const slice = (index: number, prNumber: number | null, issue?: string): WorkSlice => ({
  index,
  title: `Slice ${index + 1}`,
  checked: false,
  prNumber,
  ...(issue ? { issue: { id: issue, key: issue, url: '', tracker: { connectionId: '1', kind: 'work', id: issue } } } : {}),
});

const work = (number: number, slices: WorkSlice[], prs?: number[]): IssueView => ({
  id: `${REPO}#${number}`,
  key: `${REPO}#${number}`,
  number,
  title: `Issue ${number}`,
  url: '',
  status: 'in-progress',
  slices,
  ...(prs ? { prs } : {}),
});

const github = (over: Partial<RepoGithub>): RepoGithub => ({
  repo: REPO,
  fetchedAt: '2026-12-17T00:00:00.000Z',
  issues: [],
  openIssues: [],
  prs: [],
  prIssue: {},
  previews: [],
  blocks: {},
  ...over,
});

const at = (number: number, gh: RepoGithub, runKind?: 'issue' | 'pr') => placeOf(REPO, resolveItem(number, gh, runKind)!, gh);

describe("an item's place in the chat", () => {
  it("is the issue's for an issue done in one go and its PR", () => {
    // Arrange
    const gh = github({ issues: [work(12, [slice(0, 51)])], prs: [pr(51, 'ronin/12/slice-1')], prIssue: { 51: 12 } });

    // Act
    const issue = at(12, gh);
    const change = at(51, gh);

    // Assert
    expect(issue).toEqual({ item: `${REPO}#12`, kind: 'issue', related: [`${REPO}#51`], branch: 'ronin/12/slice-1' });
    expect(change).toEqual({ item: `${REPO}#51`, kind: 'change', related: [`${REPO}#12`], branch: 'ronin/12/slice-1' });
  });

  it("is the epic's for its spec's PR, and the sub-issue's for a slice's", () => {
    // Arrange
    const gh = github({
      issues: [work(20, [slice(0, 61, `${REPO}#21`), slice(1, null, `${REPO}#22`)], [60])],
      prs: [pr(60, 'ronin/20/spec'), pr(61, 'ronin/20/slice-1')],
      prIssue: { 60: 20, 61: 20 },
    });

    // Act
    const epic = at(20, gh);
    const spec = at(60, gh);
    const sub = at(21, gh);
    const slicePr = at(61, gh);

    // Assert
    expect(epic).toMatchObject({ related: [`${REPO}#60`], branch: 'ronin/20/spec' });
    expect(spec.related).toEqual([`${REPO}#20`]);
    expect(sub).toMatchObject({ item: `${REPO}#21`, related: [`${REPO}#61`], branch: 'ronin/20/slice-1' });
    expect(slicePr.related).toEqual([`${REPO}#21`]);
  });

  it("is the issue's for one taken up again, with the pull request it had before (#1423)", () => {
    // Arrange
    const again = { ...work(12, [slice(1, 52)]), past: [51] };
    const gh = github({ issues: [again], prs: [pr(52, 'ronin/12/slice-2')], prIssue: { 52: 12 } });

    // Act
    const issue = at(12, gh);
    const change = at(52, gh);

    // Assert
    expect(issue.branch).toBe('ronin/12/slice-2');
    expect(issue.related).toEqual([`${REPO}#52`, `${REPO}#51`]);
    expect(change.related).toEqual([`${REPO}#12`]);
  });

  it("is its own for a slice's PR without a sub-issue, also before its plan has it", () => {
    // Arrange
    const gh = github({
      issues: [work(30, [slice(0, 71), slice(1, null)])],
      prs: [pr(71, 'ronin/30/slice-1'), pr(72, 'ronin/30/slice-2')],
      prIssue: { 71: 30, 72: 30 },
    });

    // Act
    const places = [at(30, gh), at(71, gh), at(72, gh)];

    // Assert
    expect(places.map((p) => p.related)).toEqual([[], [], []]);
    expect(places[0]!.branch).toBeNull();
  });

  it("is the issue's a person's PR closes, open or closed, and its own when it has none", () => {
    // Arrange
    const gh = github({
      openIssues: [{ number: 40 } as RepoGithub['openIssues'][number]],
      prs: [pr(81, 'arregla-el-carrito'), pr(82, 'sin-issue')],
      prIssue: { 81: 40 },
      closedBy: { 41: 83 },
    });

    // Act
    const closing = at(81, gh);
    const alone = at(82, gh);
    const merged = at(83, gh, 'pr');
    const closedIssue = at(41, gh);

    // Assert
    expect(closing.related).toEqual([`${REPO}#40`]);
    expect(alone.related).toEqual([]);
    expect(merged).toMatchObject({ related: [`${REPO}#41`], branch: null });
    expect(closedIssue).toMatchObject({ related: [`${REPO}#83`], branch: null });
  });

  it("is the work's of another tracker, by its key, and its PR's", () => {
    // Arrange
    const tracker = { connectionId: '7', kind: 'work' as const, id: 'abc' };
    const linear: IssueView = { ...work(0, [], [91]), id: 'tienda/ENG-12', key: 'ENG-12', number: undefined, tracker };
    const gh = github({ issues: [linear], prs: [pr(91, 'eng-12-cupones')] });

    // Act
    const issue = placeOf(REPO, { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker, pr: 91 }, gh);
    const change = at(91, gh);

    // Assert
    expect(issue).toEqual({ item: 'tienda/ENG-12', kind: 'issue', related: [`${REPO}#91`], branch: 'eng-12-cupones' });
    expect(change.related).toEqual(['tienda/ENG-12']);
  });

  it('is its own while the repo has not been read', () => {
    // Act
    const place = placeOf(REPO, { kind: 'pr', number: 5 }, undefined);

    // Assert
    expect(place).toEqual({ item: `${REPO}#5`, kind: 'change', related: [], branch: null });
  });
});
