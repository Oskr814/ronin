import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Discussion, OpenPr } from '../types.js';

// Merging in the item's list (#1081): offered when the PR is ready, from
// what the dashboard already read of the repo.
const state = vi.hoisted(() => ({ reviewed: {} as Record<string, string>, runsCi: true, fail: false }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoAppPaths: async () => ({}),
}));
vi.mock('@domains/portal/close-note.js', () => ({ requestBehind: async () => null }));
vi.mock('@platform/state/local-state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/state/local-state.js')>()),
  getInternalReviews: async () => {
    if (state.fail) throw new Error('sin base');
    return { reviewed: state.reviewed, failed: {}, seeded: true };
  },
  getOwnApprovals: async () => ({}),
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({
    project: { repo: 'northwind/shoppingcart' },
    code: { actor: { profile: 'service_account', identity: { id: 'u-ronin' } }, runsCi: async () => state.runsCi },
  }),
  personIdentity: async () => ({ id: 'u-persona', login: 'persona' }),
}));

const { actionsOf } = await import('../service/detail.js');

const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x', worktreeBaseRef: 'origin/main' };
const LISTED: OpenPr = {
  number: 27,
  title: '',
  url: '',
  author: 'beto',
  isDraft: false,
  headRefName: 'feat/total',
  headRefOid: 'h1',
  baseRefName: 'main',
  reviewDecision: 'APPROVED',
  checks: [{ name: 'CI', outcome: 'passed' }],
  mergeable: 'MERGEABLE',
};
const DOC: Discussion = { number: 27, title: '', body: '', author: 'beto', createdAt: '', url: '', state: 'OPEN', isDraft: false, comments: [] };
const VIEWER = { login: 'persona', access: { admin: true, repos: [] } };

async function merging(listed: Partial<OpenPr> = {}, doc: Partial<Discussion> = {}, others: OpenPr[] = []) {
  const pr = { ...LISTED, ...listed };
  const gh = {
    repo: ENTRY.productRepo,
    fetchedAt: '',
    blocks: {},
    previews: [],
    openIssues: [],
    prIssue: {},
    issues: [],
    prs: [pr, ...others],
  };
  const detail = { fetchedAt: '', pr: { ...DOC, headRefName: pr.headRefName, ...doc } };
  const actions = await actionsOf({ entry: ENTRY, ref: { kind: 'pr', number: 27 }, gh, detail }, VIEWER);

  return actions.find((a) => a.id === 'merge');
}

beforeEach(() => {
  Object.assign(state, { reviewed: {}, runsCi: true, fail: false });
});

describe('merging, in the list', () => {
  it('is offered when ready, in the header and with a confirmation in the chat', async () => {
    const action = await merging();

    expect(action).toMatchObject({ label: 'Mergear', place: 'head', confirm: true, target: 27 });
  });

  it('is not while something is missing', async () => {
    const missing = await Promise.all([
      merging({ checks: [{ name: 'CI', outcome: 'pending' }] }),
      merging({ checks: [{ name: 'CI', outcome: 'failed' }] }),
      merging({ reviewDecision: 'REVIEW_REQUIRED' }),
      merging({ mergeable: 'CONFLICTING' }),
      merging({ mergeable: 'UNKNOWN' }),
      merging({ baseRefName: 'feat/abajo' }, {}, [{ ...LISTED, number: 26, headRefName: 'feat/abajo' }]),
      merging({ headRefName: 'ronin/5/slice-1' }),
    ]);

    expect(missing).toEqual(missing.map(() => undefined));
  });

  it('is for an approval also where the base has no rule about reviews', async () => {
    const none = await merging({ reviewDecision: '' });
    const approved = await merging({ reviewDecision: '' }, { decisions: [{ author: 'ana', state: 'APPROVED' }] });
    const disputed = await merging(
      { reviewDecision: '' },
      {
        decisions: [
          { author: 'ana', state: 'APPROVED' },
          { author: 'carla', state: 'CHANGES_REQUESTED' },
        ],
      },
    );

    expect([none, approved, disputed].map(Boolean)).toEqual([false, true, false]);
  });

  it("waits for checks, but for a repo that doesn't run any", async () => {
    const waiting = await merging({ checks: [{ name: 'ronin/review', outcome: 'passed' }] });
    state.runsCi = false;
    const without = await merging({ checks: [] });

    expect([waiting, without].map(Boolean)).toEqual([false, true]);
  });

  it("is not for a spec, nor when it can't be told", async () => {
    const spec = await merging({ headRefName: 'ronin/12/spec' });
    state.fail = true;
    const unknown = await merging();

    expect([spec, unknown]).toEqual([undefined, undefined]);
  });
});
