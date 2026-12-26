import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';
import type { Conversation } from '@domains/chat/types.js';

// What the page offers who writes in the chat (#1081), kept with their
// message: a PR's actions on the PR, also in a conversation opened from its
// issue; the issue's own, on the issue.

const REPO = 'northwind/shoppingcart';

// The preview of PR 51, as its page and its issue's show it.
const page = vi.hoisted(() => ({ detail: {} as { preview?: { prNumber: number; paused?: boolean; users: [] }; pr?: { state: string } } }));

// Whether the item's work goes by a plan (#1241).
const plan = vi.hoisted(() => ({ there: false }));
vi.mock('../actions/plan-change.js', () => ({ PLAN_ACTIONS: ['plan-edit-part'], planOfItem: async () => (plan.there ? {} : null) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  // Issue 12, whose page shows its PR 51.
  itemContext: async (_: Access, id: string) => {
    const { detail } = page;
    if (id === 'northwind/shoppingcart#12') return { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'issue', number: 12, pr: 51 }, detail };
    if (id === 'northwind/shoppingcart#51') return { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'pr', number: 51, issue: 12 }, detail };

    return null;
  },
  actionsOf: async (ctx: { ref: { kind: string } }) =>
    (ctx.ref.kind === 'pr' ? ['approve', 'close-pr', 'preview', 'auto-merge-on'] : ['assign', 'preview', 'close-issue']).map((id) => ({ id })),
}));

const { offeredFor } = await import('../offered.js');

const who = { login: 'ana-dev', access: { admin: true, repos: [] } };
const conversation = (items: string[], kind: Conversation['kind'] = 'item'): Conversation => ({
  id: 'c1',
  kind,
  repo: REPO,
  workspaceId: null,
  owner: null,
  title: null,
  items,
  createdAt: '',
  activeAt: '',
});

const READER = { admin: false, repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: false, acciones: false, desplegar: false } }] } as Access;

describe("the data of the item's preview", () => {
  afterEach(() => {
    page.detail = {};
  });

  it('is offered while it is up, on its PR, from the issue and from the PR', async () => {
    // Arrange
    page.detail = { preview: { prNumber: 51, users: [] } };

    // Act
    const both = await Promise.all([12, 51].map((n) => offeredFor(who, conversation([`${REPO}#${n}`]))));

    // Assert
    for (const offered of both) for (const action of ['app.exec', 'preview.restart']) expect(offered).toContainEqual({ action, item: `${REPO}#51` });
  });

  it('is not offered without a preview, with a paused one, nor to who has no acciones', async () => {
    // Arrange
    const names = async (viewer: Parameters<typeof offeredFor>[0]) => (await offeredFor(viewer, conversation([`${REPO}#12`])))?.map((o) => o.action);

    // Act
    const none = await names(who);
    page.detail = { preview: { prNumber: 51, paused: true, users: [] } };
    const paused = await names(who);
    page.detail = { preview: { prNumber: 51, users: [] } };
    const reader = await names({ login: 'ana-dev', access: READER });

    // Assert
    for (const offered of [none, paused, reader]) {
      expect(offered).toContain('read.item');
      expect(offered).not.toContain('app.exec');
      expect(offered).not.toContain('preview.restart');
    }
  });
});

describe('what the page offers in the chat', () => {
  it('puts the PR’s actions on the PR, also from its issue’s conversation, and the rest on the issue', async () => {
    // Act
    const offered = await offeredFor(who, conversation([`${REPO}#12`]));

    // Assert
    expect(offered).toEqual([
      { action: 'approve', item: `${REPO}#51` },
      { action: 'close-pr', item: `${REPO}#51` },
      { action: 'preview', item: `${REPO}#51` },
      { action: 'auto-merge-on', item: `${REPO}#51` },
      { action: 'assign', item: `${REPO}#12` },
      { action: 'close-issue', item: `${REPO}#12` },
      { action: 'page.actions', item: `${REPO}#51` },
      { action: 'read.item', item: `${REPO}#51` },
      { action: 'read.diff', item: `${REPO}#51` },
      { action: 'read.checks', item: `${REPO}#51` },
      { action: 'read.findings', item: `${REPO}#51` },
      { action: 'read.file', item: `${REPO}#51` },
      { action: 'read.issues', item: `${REPO}#51` },
      { action: 'read.repos', item: `${REPO}#51` },
      { action: 'read.files', item: `${REPO}#51` },
      { action: 'read.runs', item: `${REPO}#51` },
      { action: 'read.meeting', item: `${REPO}#51` },
      { action: 'read.requests', item: `${REPO}#51` },
      { action: 'read.models', item: `${REPO}#51` },
      { action: 'new-issue', item: `${REPO}#51` },
    ]);
  });

  it('offers a new issue, as the «+» of the repo does, only to who has acciones there (#1086)', async () => {
    // Arrange
    const reader = { login: 'ana-dev', access: READER };

    // Act
    const offered = await offeredFor(reader, conversation([`${REPO}#51`]));

    // Assert
    expect(offered?.map((o) => o.action)).not.toContain('new-issue');
    // Reading needs no permission but seeing the repository (#959).
    expect(offered?.map((o) => o.action)).toContain('read.item');
  });

  it("offers changing the parts of the work's plan, when it has one, only to who has acciones (#1241)", async () => {
    // Arrange
    plan.there = true;

    // Act
    const [acting, reading] = await Promise.all([
      offeredFor(who, conversation([`${REPO}#12`])),
      offeredFor({ login: 'luis-qa', access: READER }, conversation([`${REPO}#12`])),
    ]);
    plan.there = false;
    const without = await offeredFor(who, conversation([`${REPO}#12`]));

    // Assert
    const has = (offered: typeof acting) => offered!.some((o) => o.action === 'plan-edit-part');
    expect([has(acting), has(reading), has(without)]).toEqual([true, false, false]);
  });

  it('offers analyzing an open PR, with no button of the page, only to who has acciones (#1149)', async () => {
    // Arrange
    const names = async (viewer: Parameters<typeof offeredFor>[0]) => await offeredFor(viewer, conversation([`${REPO}#12`]));
    page.detail = { pr: { state: 'OPEN' } };

    // Act
    const open = await names(who);
    const reader = await names({ login: 'ana-dev', access: READER });
    page.detail = { pr: { state: 'MERGED' } };
    const merged = await names(who);
    page.detail = {};

    // Assert
    expect(open).toContainEqual({ action: 'analyze', item: `${REPO}#51` });
    expect(reader?.map((o) => o.action)).not.toContain('analyze');
    expect(merged?.map((o) => o.action)).not.toContain('analyze');
  });

  it('offers nothing in a conversation of the workspace', async () => {
    // Act
    const offered = await offeredFor(who, conversation([], 'workspace'));

    // Assert
    expect(offered).toBeNull();
  });
});
