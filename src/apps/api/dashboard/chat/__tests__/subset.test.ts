import { describe, expect, it } from 'vitest';
import {
  CHAT_ACTION_NAMES,
  CHAT_ACTION_OF,
  CHAT_READS,
  chatActionsFor,
  WORKSPACE_ACTION_IDS,
  type ChatActionId,
  type ChatActionName,
  type WorkspaceActionId,
} from '@platform/actions/catalog/chat.js';
import type { ActionId } from '@apps/api/dashboard/items/types.js';

// The issue's rule (#1081): the chat offers a subset of what the page
// offers, never more. Each name of the chat is an action of the page's list
// (the types say it), or of Hoy's in the workspace's chat (#1083), and with
// any list the chat asks for nothing else.

// Fails to compile when a name of the chat points at an id neither page has.
const everyNameIsThePages: ChatActionId extends ActionId | WorkspaceActionId ? true : false = true;

const CHAT_IDS = [...new Set(CHAT_ACTION_NAMES.flatMap((name) => CHAT_ACTION_OF[name]?.action ?? []))];
const OTHERS: ActionId[] = ['close-issue', 'finish-work', 'pause-work'];

// Every list the page could offer of those ids: 2^n.
function everyList(ids: string[]): string[][] {
  return ids.reduce<string[][]>((lists, id) => [...lists, ...lists.map((list) => [...list, id])], [[]]);
}

describe('what the chat offers', () => {
  it('names an action of the page for each one but the reads (the page, another item or repository, #959) and noting a gap (#1143)', () => {
    // Act
    const without = CHAT_ACTION_NAMES.filter((name) => CHAT_ACTION_OF[name] === null);

    // Assert
    expect(everyNameIsThePages).toBe(true);
    expect(without).toEqual(['page.actions', 'read.item', 'read.diff', 'read.file', 'read.repos', 'read.files', 'gap.note']);
    expect(CHAT_READS).toEqual(['page.actions', 'read.item', 'read.diff', 'read.file', 'read.repos', 'read.files']);
  });

  it("is, with any list of the item's page or of Hoy, a subset of it", () => {
    // Arrange: each page's lists apart, so they stay 2^n of a few.
    const onHoy = new Set<string>(WORKSPACE_ACTION_IDS);
    const lists = [...everyList([...CHAT_IDS.filter((id) => !onHoy.has(id)), ...OTHERS]), ...everyList([...WORKSPACE_ACTION_IDS, ...OTHERS])];

    // Act
    const outside = lists.flatMap((offered) =>
      chatActionsFor(offered).flatMap((name) => {
        const of = CHAT_ACTION_OF[name];

        return of && !offered.includes(of.action) ? [`${name} con [${offered.join(', ')}]`] : [];
      }),
    );

    // Assert
    expect(lists.length).toBeGreaterThan(1000);
    expect(outside).toEqual([]);
  });

  it('offers what takes a blocked work up again only when the page offers it (#1085)', () => {
    // Act
    const blocked = chatActionsFor(['unblock', 'spec', 'retry-writes', 'rerun-checks']);
    const answered = chatActionsFor(['close-issue']);

    // Assert
    expect(blocked).toEqual(['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun', ...CHAT_READS]);
    expect(answered).toEqual(CHAT_READS);
    expect((['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun'] as ChatActionName[]).map((name) => CHAT_ACTION_OF[name]?.card)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it('offers in the workspace only what Hoy offers: Nuevo issue and Delegar a ronin on a card, and reading what needs someone (#1083)', () => {
    // Act
    const all = chatActionsFor([...WORKSPACE_ACTION_IDS]);
    const reads = chatActionsFor(['attention']);
    const onAnItem = chatActionsFor(['approve', 'merge', 'close-pr']);

    // Assert
    expect(all.filter((name) => !CHAT_READS.includes(name))).toEqual(['work.delegate', 'issues.create', 'today.attention']);
    expect(reads.filter((name) => !CHAT_READS.includes(name))).toEqual(['today.attention']);
    expect(onAnItem).not.toContain('issues.create');
    expect(onAnItem).not.toContain('work.delegate');
    expect([CHAT_ACTION_OF['work.delegate'].card, CHAT_ACTION_OF['issues.create'].card, CHAT_ACTION_OF['today.attention'].card]).toEqual([true, true, false]);
  });

  it('offers a comment of its own only with the box Comentar, on a card (#959)', () => {
    // Act
    const withBox = chatActionsFor(['comment']);
    const onlyReplies = chatActionsFor(['reply-comment']);

    // Assert
    expect(withBox).toEqual(['comment.post', ...CHAT_READS]);
    expect(onlyReplies).not.toContain('comment.post');
    expect(CHAT_ACTION_OF['comment.post']).toEqual({ action: 'comment', card: true });
  });

  it('offers nothing to ask but reading when the page offers nothing', () => {
    // Act
    const offered = chatActionsFor([]);

    // Assert
    expect(offered).toEqual(CHAT_READS);
  });
});
