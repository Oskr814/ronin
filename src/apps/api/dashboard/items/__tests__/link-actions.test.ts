import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { listActions } = await import('../actions.js');

// Vincular, Reemplazar and Desvincular un pull request (#945, #956): on an
// issue of Jira, among the repo's open pull requests that are no issue's yet.

const TRACKER = { connectionId: 'c-jira', kind: 'work' as const, id: '10042' };
const REF = { kind: 'work' as const, id: 'tienda/APP-123', key: 'APP-123', tracker: TRACKER };
const PENDING = { ...REF, pending: { workspace: 'tienda', repos: ['northwind/shoppingcart'] } };
const doc = (tracker: string, status: 'open' | 'closed' = 'open') => ({
  fetchedAt: '',
  work: { tracker, key: 'APP-123', title: '', body: '', url: '', status, stateName: 'En curso', comments: [] },
});
const pr = (number: number, title: string) => ({
  number,
  title,
  url: `https://github.com/northwind/shoppingcart/pull/${number}`,
  author: 'persona',
  isDraft: false,
  headRefName: `fix/${number}`,
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
});
const work = (over: Record<string, unknown> = {}) => ({
  id: 'tienda/APP-123',
  key: 'APP-123',
  title: '',
  url: '',
  status: 'other' as const,
  slices: [],
  ...over,
});
const gh = (issues: Array<ReturnType<typeof work>> = [], over: Record<string, unknown> = {}) => ({
  repo: 'northwind/shoppingcart',
  fetchedAt: '',
  blocks: {},
  previews: [],
  openIssues: [],
  prIssue: { 205: 31 },
  issues: [
    ...issues,
    { id: 'tienda/APP-9', key: 'APP-9', title: '', url: '', status: 'in-progress' as const, slices: [{ index: 0, title: '', checked: false, prNumber: 208 }] },
  ],
  prs: [pr(212, 'Aplica el descuento por volumen'), pr(208, 'Slice de otro issue'), pr(205, 'Cierra un issue de GitHub'), pr(214, 'Redondea el IVA por línea')],
  ...over,
});
type Picked = { label: string; prs?: Array<{ number: number }>; linked?: Array<{ number: number }> };
const find = (actions: Array<{ id: string }>, id: string) => actions.find((a) => a.id === id) as Picked | undefined;
const link = (actions: Array<{ id: string }>) => find(actions, 'link-pr');
const linked = (...numbers: Array<[number, 'open' | 'merged' | 'closed']>) => numbers.map(([number, state]) => ({ number, url: '', state }));

describe('link actions', () => {
  it("offers to link one of the open pull requests that are no issue's, on an issue the model doesn't have yet", () => {
    const actions = listActions(PENDING, gh(), doc('Jira'), 'persona');

    expect(link(actions)?.prs?.map((p) => p.number)).toEqual([212, 214]);
  });

  it('offers it on an undelegated one without a pull request, next to delegating it', () => {
    const actions = listActions(REF, gh([work({ undelegated: true })]), doc('Jira'), 'persona');

    expect(actions.map((a) => a.id)).toEqual(expect.arrayContaining(['assign', 'link-pr']));
  });

  it("offers to unlink only the ones a person linked, and nothing on ronin's own", () => {
    const mine = listActions({ ...REF, pr: 212 }, gh([work({ undelegated: true, prs: [212], linked: linked([212, 'open']) })]), doc('Jira'), 'persona');
    const ronins = listActions({ ...REF, pr: 212 }, gh([work({ prs: [212] })]), doc('Jira'), 'persona');

    expect(find(mine, 'unlink-pr')?.linked?.map((p) => p.number)).toEqual([212]);
    expect(ronins.map((a) => a.id)).not.toEqual(expect.arrayContaining(['unlink-pr', 'link-pr', 'replace-pr']));
  });

  it('offers to link another one next to it, and to replace an open one by another', () => {
    const actions = listActions(
      { ...REF, pr: 212 },
      gh([work({ undelegated: true, prs: [212, 190], linked: linked([212, 'open'], [190, 'merged'], [150, 'closed']) })]),
      doc('Jira'),
      'persona',
    );

    expect(link(actions)).toEqual(expect.objectContaining({ label: 'Vincular otro pull request', prs: [expect.objectContaining({ number: 214 })] }));
    expect(find(actions, 'replace-pr')?.linked?.map((p) => p.number)).toEqual([212]);
    expect(find(actions, 'replace-pr')?.prs?.map((p) => p.number)).toEqual([214]);
    expect(find(actions, 'unlink-pr')).toEqual(
      expect.objectContaining({
        label: 'Desvincular un pull request',
        linked: [expect.objectContaining({ number: 212 }), expect.objectContaining({ number: 190 })],
      }),
    );
  });

  it('offers no replacing once every one merged', () => {
    const actions = listActions({ ...REF, pr: 190 }, gh([work({ prs: [190], linked: linked([190, 'merged']) })]), doc('Jira'), 'persona');

    expect(actions.map((a) => a.id)).toEqual(expect.arrayContaining(['link-pr', 'unlink-pr']));
    expect(find(actions, 'replace-pr')).toBeUndefined();
  });

  it('offers neither on another tracker, nor on a closed issue', () => {
    const linear = listActions(PENDING, gh(), doc('Linear'), 'persona');
    const closed = listActions(REF, gh([work({ undelegated: true })]), doc('Jira', 'closed'), 'persona');

    expect(link(linear)).toBeUndefined();
    expect(link(closed)).toBeUndefined();
  });
});
