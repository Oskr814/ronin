import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';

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
// The person's account, and the one ronin writes with: another.
const PERSON = vi.hoisted(() => ({ id: 'u-persona', login: 'persona' }));
const account = vi.hoisted(() => ({ fail: false }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => {
    if (account.fail) throw new Error('sin conexión');
    return { code: { actor: { profile: 'service_account', identity: { id: 'u-ronin' } } } };
  },
  personIdentity: async () => PERSON,
}));
const close = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('@domains/model/writes.js', () => ({ modelWrites: () => ({ close }) }));

vi.mock('@apps/api/dashboard/spec/stop.js', () => ({ stopSpecOf: async () => {} }));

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
const ON_PR = { entry: ENTRY, ref: { kind: 'pr' as const, number: 849 }, gh: GH, detail: { fetchedAt: '', pr: doc } };
const VIEWER = { login: 'persona', access: { admin: true, repos: [] } };
const ids = (actions: Array<{ id: string }>) => actions.map((a) => a.id);

beforeEach(() => {
  request.behind = null;
  account.fail = false;
  close.mockClear();
});

describe('actionsOf', () => {
  it("offers a preview of the repo's apps, with the one the PR changes picked", async () => {
    const actions = await actionsOf(ON_PR, VIEWER);

    expect(actions.find((a) => a.id === 'preview')).toMatchObject({ apps: ['webapp', 'backoffice'], app: 'backoffice' });
  });

  it("offers what's decided on the PR by who looks at it: not approving their own", async () => {
    // Act
    const others = ids(await actionsOf(ON_PR, VIEWER));
    const own = ids(await actionsOf({ ...ON_PR, detail: { fetchedAt: '', pr: { ...doc, authorRef: PERSON } } }, VIEWER));

    // Assert
    expect(others).toEqual(expect.arrayContaining(['approve', 'request-changes', 'close-pr']));
    expect(own).toContain('close-pr');
    expect(own).not.toEqual(expect.arrayContaining(['approve']));
    expect(own).not.toEqual(expect.arrayContaining(['request-changes']));
  });

  it('offers nothing without the permission', async () => {
    const access = {
      admin: false,
      repos: [{ repo: ENTRY.productRepo, role: 'ver', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }],
    };

    const actions = await actionsOf(ON_PR, { login: 'persona', access: access as Access });

    expect(actions).toEqual([]);
  });

  it('goes on without the account when it cannot be read', async () => {
    account.fail = true;

    const actions = await actionsOf(ON_PR, VIEWER);

    expect(ids(actions)).toContain('approve');
  });

  it("takes the reason it asks for when it runs, for another tracker's work someone asked for in the portal", async () => {
    // Arrange
    request.behind = { number: 7 };
    const actions = await actionsOf({ entry: ENTRY, ref: WORK, gh: GH, detail: { fetchedAt: '' } }, VIEWER);

    // Act
    const without = runAction(ENTRY, WORK, actions, SESSION, { id: 'discard-work' });
    await expect(without).rejects.toThrow('Falta el texto.');
    await runAction(ENTRY, WORK, actions, SESSION, { id: 'discard-work', text: 'Ya se resolvió en otro pedido' });

    // Assert
    expect(actions.find((a) => a.id === 'discard-work')?.text?.required).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });
});
