import { beforeEach, describe, expect, it, vi } from 'vitest';

// The one list (#1081): what actionsOf gives the page is what runs an
// action checks it against, with the repo's apps and the portal request behind.
const APPS = { webapp: 'apps/webapp', backoffice: 'apps/backoffice' };
const request = vi.hoisted(() => ({ behind: null as unknown }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoAppPaths: async () => APPS,
}));
vi.mock('@domains/portal/close-note.js', () => ({ requestBehind: async () => request.behind }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/repo-context.js')>()),
  withActiveRepo: (_entry: unknown, fn: () => unknown) => fn(),
}));
const close = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('@domains/model/writes.js', () => ({ modelWrites: () => ({ close }) }));

const { runAction } = await import('../actions.js');
const { actionsOf } = await import('../service/detail.js');

const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x' };
const SESSION = { login: 'persona', token: 't' };
const TRACKER = { connectionId: 'c-linear', kind: 'work' as const, id: 'ENG-12' };
const WORK = { kind: 'work' as const, id: 'tienda/ENG-12', key: 'ENG-12', tracker: TRACKER };
const PR = {
  number: 849,
  title: '',
  url: '',
  author: 'ronin-agent',
  isDraft: false,
  headRefName: 'ronin/844/slice-1',
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
};
const GH = {
  repo: ENTRY.productRepo,
  fetchedAt: '',
  blocks: {},
  previews: [],
  openIssues: [],
  prIssue: {},
  issues: [{ id: WORK.id, key: 'ENG-12', title: '', url: '', status: 'in-progress' as const, slices: [] }],
  prs: [PR],
};
const doc = { number: 849, title: '', body: '', author: '', createdAt: '', url: '', state: 'OPEN', comments: [], files: ['apps/backoffice/a.ts'] };

beforeEach(() => {
  request.behind = null;
  close.mockClear();
});

describe('actionsOf', () => {
  it("offers a preview of the repo's apps, with the one the PR changes picked", async () => {
    const actions = await actionsOf({ entry: ENTRY, ref: { kind: 'pr', number: 849 }, gh: GH, detail: { fetchedAt: '', pr: doc } });

    expect(actions.find((a) => a.id === 'preview')).toMatchObject({ apps: ['webapp', 'backoffice'], app: 'backoffice' });
  });

  it("takes the reason it asks for when it runs, for another tracker's work someone asked for in the portal", async () => {
    // Arrange
    request.behind = { number: 7 };
    const actions = await actionsOf({ entry: ENTRY, ref: WORK, gh: GH, detail: { fetchedAt: '' } });

    // Act
    const without = runAction(ENTRY, WORK, actions, SESSION, { id: 'discard-work' });
    await expect(without).rejects.toThrow('Falta el texto.');
    await runAction(ENTRY, WORK, actions, SESSION, { id: 'discard-work', text: 'Ya se resolvió en otro pedido' });

    // Assert
    expect(actions.find((a) => a.id === 'discard-work')?.text?.required).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });
});
