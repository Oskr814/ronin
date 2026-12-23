// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatClass, chatShown, hideChat, showChat } from './chat.js';
import { S } from './store.js';

describe('the chat in the right column', () => {
  afterEach(() => {
    S.chat.view = 'side';
    S.chat.over = false;
    localStorage.clear();
  });

  it('hidden, stays hidden and is remembered, until it is shown again', () => {
    // Act
    hideChat(false);
    const hidden = [chatShown(false), chatClass(false), JSON.parse(localStorage.getItem('ronin-chat')!).view];
    showChat(false);
    const shown = [chatShown(false), chatClass(false), JSON.parse(localStorage.getItem('ronin-chat')!).view];

    // Assert
    expect(hidden).toEqual([false, ' chat-hidden', 'hidden']);
    expect(shown).toEqual([true, '', 'side']);
  });

  it('on a page that takes its room, starts hidden and goes over it, without changing the other pages', () => {
    // Act
    const before = chatShown(true);
    showChat(true);
    const over = [chatShown(true), chatClass(true)];
    hideChat(true);
    const after = [chatShown(true), chatShown(false)];

    // Assert
    expect(before).toBe(false);
    expect(over).toEqual([true, ' chat-over']);
    expect(after).toEqual([false, true]);
  });

  it('focuses the box once drawn, and breaks nothing if the page is gone by then', () => {
    // Arrange
    vi.useFakeTimers();
    showChat(false);
    vi.stubGlobal('document', undefined);

    // Act
    const late = () => vi.runAllTimers();

    // Assert
    expect(late).not.toThrow();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
