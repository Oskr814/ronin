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
const OTHERS: ActionId[] = ['discard-writes', 'live-edit'];

// The lists that tell whether a name follows its own id: none, each id alone,
// each pair, all but one and all. Not every list there could be: those are
// 2^n, and with the 33 ids of an item's page the test ran out of memory.
function listsOf(ids: string[]): string[][] {
  const pairs = ids.flatMap((id, i) => ids.slice(i + 1).map((other) => [id, other]));
  const allButOne = ids.map((id) => ids.filter((other) => other !== id));

  return [[], ...ids.map((id) => [id]), ...pairs, ...allButOne, ids];
}

describe('what the chat offers', () => {
  it('names an action of the page for each one but the reads (the page, another item or repository, #959) and noting a gap (#1143)', () => {
    // Act
    const without = CHAT_ACTION_NAMES.filter((name) => CHAT_ACTION_OF[name] === null);

    // Assert
    expect(everyNameIsThePages).toBe(true);
    expect(without).toEqual([
      'preview.logs',
      'preview.restart',
      'page.actions',
      'read.item',
      'read.diff',
      'read.checks',
      'read.findings',
      'read.file',
      'read.issues',
      'read.runs',
      'read.meeting',
      'read.requests',
      'read.models',
      'read.repos',
      'read.files',
      'gap.note',
    ]);
    expect(CHAT_READS).toEqual([
      'preview.logs',
      'page.actions',
      'read.item',
      'read.diff',
      'read.checks',
      'read.findings',
      'read.file',
      'read.issues',
      'read.runs',
      'read.meeting',
      'read.requests',
      'read.models',
      'read.repos',
      'read.files',
    ]);
  });

  it("is, with each id of the item's page or of Hoy there or missing, a subset of it", () => {
    // Arrange
    const onHoy = new Set<string>(WORKSPACE_ACTION_IDS);
    const lists = [...listsOf([...CHAT_IDS.filter((id) => !onHoy.has(id)), ...OTHERS]), ...listsOf([...WORKSPACE_ACTION_IDS, ...OTHERS])];

    // Act
    const outside = lists.flatMap((offered) =>
      chatActionsFor(offered).flatMap((name) => {
        const of = CHAT_ACTION_OF[name];

        return of && !offered.includes(of.action) ? [`${name} con [${offered.join(', ')}]`] : [];
      }),
    );

    // Assert
    expect(new Set(lists.flat())).toEqual(new Set([...CHAT_IDS, ...WORKSPACE_ACTION_IDS, ...OTHERS]));
    expect(outside).toEqual([]);
  });

  it('offers what takes a blocked work up again only when the page offers it (#1085)', () => {
    // Act
    const blocked = chatActionsFor(['unblock', 'spec', 'retry-writes', 'rerun-checks']);
    const answered = chatActionsFor(['close-issue']);

    // Assert
    expect([...blocked].sort()).toEqual(['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun', ...CHAT_READS].sort());
    expect([...answered].sort()).toEqual(['issue.close', ...CHAT_READS].sort());
    expect((['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun'] as ChatActionName[]).map((name) => CHAT_ACTION_OF[name]?.card)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it('offers in the workspace only what Hoy offers: Nuevo issue and Delegar on a card, and reading what needs someone (#1083)', () => {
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
