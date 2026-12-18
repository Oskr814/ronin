import { describe, expect, it, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';
import type { Conversation } from '@domains/chat/types.js';

// What the page offers who writes in the chat (#1081), kept with their
// message: a PR's actions on the PR, also in a conversation opened from its
// issue; the issue's own, on the issue.

const REPO = 'northwind/shoppingcart';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  // Issue 12, whose page shows its PR 51.
  itemContext: async (_: Access, id: string) => {
    if (id === 'northwind/shoppingcart#12') return { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'issue', number: 12, pr: 51 } };
    if (id === 'northwind/shoppingcart#51') return { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'pr', number: 51, issue: 12 } };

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

describe('what the page offers in the chat', () => {
  it('puts the PR’s actions on the PR, also from its issue’s conversation, and the rest on the issue', async () => {
    // Act
    const offered = await offeredFor(who, conversation([`${REPO}#12`]));

    // Assert
    expect(offered).toEqual([
      { action: 'approve', item: `${REPO}#51` },
      { action: 'close-pr', item: `${REPO}#51` },
      { action: 'preview', item: `${REPO}#51` },
      { action: 'assign', item: `${REPO}#12` },
      { action: 'page.actions', item: `${REPO}#51` },
      { action: 'read.item', item: `${REPO}#51` },
      { action: 'read.diff', item: `${REPO}#51` },
      { action: 'read.file', item: `${REPO}#51` },
      { action: 'new-issue', item: `${REPO}#51` },
    ]);
  });

  it('offers a new issue, as the «+» of the repo does, only to who has acciones there (#1086)', async () => {
    // Arrange
    const reader = {
      login: 'ana-dev',
      access: { admin: false, repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: false, acciones: false, desplegar: false } }] } as Access,
    };

    // Act
    const offered = await offeredFor(reader, conversation([`${REPO}#51`]));

    // Assert
    expect(offered?.map((o) => o.action)).not.toContain('new-issue');
    // Reading needs no permission but seeing the repository (#959).
    expect(offered?.map((o) => o.action)).toContain('read.item');
  });

  it('offers nothing in a conversation of the workspace', async () => {
    // Act
    const offered = await offeredFor(who, conversation([], 'workspace'));

    // Assert
    expect(offered).toBeNull();
  });
});
