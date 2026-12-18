import { describe, expect, it } from 'vitest';
import { CHAT_ACTION_NAMES, CHAT_ACTION_OF, chatActionsFor, type ChatActionId, type ChatActionName } from '@platform/actions/catalog/chat.js';
import type { ActionId } from '@apps/api/dashboard/items/types.js';

// The issue's rule (#1081): the chat offers a subset of what the page
// offers, never more. Each name of the chat is an action of the page's list
// (the types say it), and with any list the chat asks for nothing else.

// Fails to compile when a name of the chat points at an id the page doesn't have.
const everyNameIsThePages: ChatActionId extends ActionId ? true : false = true;

const CHAT_IDS = [...new Set(CHAT_ACTION_NAMES.flatMap((name) => CHAT_ACTION_OF[name]?.action ?? []))];
const OTHERS: ActionId[] = ['close-issue', 'finish-work', 'pause-work'];

// Every list the page could offer of those ids: 2^n.
function everyList(ids: string[]): string[][] {
  return ids.reduce<string[][]>((lists, id) => [...lists, ...lists.map((list) => [...list, id])], [[]]);
}

describe('what the chat offers', () => {
  it('names an action of the page for each one but page.actions', () => {
    // Act
    const without = CHAT_ACTION_NAMES.filter((name) => CHAT_ACTION_OF[name] === null);

    // Assert
    expect(everyNameIsThePages).toBe(true);
    expect(without).toEqual(['page.actions']);
  });

  it('is, with any list of the page, a subset of it', () => {
    // Arrange
    const lists = everyList([...CHAT_IDS, ...OTHERS]);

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
    expect(blocked).toEqual(['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun', 'page.actions']);
    expect(answered).toEqual(['page.actions']);
    expect((['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun'] as ChatActionName[]).map((name) => CHAT_ACTION_OF[name]?.card)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it('offers nothing to ask but reading the page when the page offers nothing', () => {
    // Act
    const offered = chatActionsFor([]);

    // Assert
    expect(offered).toEqual(['page.actions']);
  });
});
