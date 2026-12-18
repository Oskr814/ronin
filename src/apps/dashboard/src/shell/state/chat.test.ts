// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { chatClass, chatShown, hideChat, setQuietShown, showChat } from './chat.js';
import { S } from './store.js';

// On a pull request the chat starts hidden: leaving the workspace's chat
// for a PR doesn't look like it was emptied.
describe('the chat on a pull request', () => {
  afterEach(() => {
    setQuietShown(null);
    S.chat.view = 'side';
  });

  it('starts hidden there, and beside the other pages as it was', () => {
    // Arrange
    S.chat.view = 'side';

    // Act
    setQuietShown('pr-1');
    const onPr = [chatShown(false), chatClass(false)];
    setQuietShown(null);
    const elsewhere = [chatShown(false), chatClass(false)];

    // Assert
    expect(onPr).toEqual([false, ' chat-hidden']);
    expect(elsewhere).toEqual([true, '']);
  });

  it('opened on a pull request, shows beside it from then on, and only there', () => {
    // Arrange
    setQuietShown('pr-2');

    // Act
    showChat(false);
    const opened = chatShown(false);
    setQuietShown('pr-3');
    const other = chatShown(false);
    setQuietShown('pr-2');
    const back = chatShown(false);

    // Assert
    expect([opened, other, back]).toEqual([true, false, true]);
  });

  it('hidden on a pull request, stays beside the other pages', () => {
    // Arrange
    setQuietShown('pr-4');
    showChat(false);

    // Act
    hideChat(false);
    const onPr = chatShown(false);
    setQuietShown(null);
    const elsewhere = chatShown(false);

    // Assert
    expect([onPr, elsewhere, S.chat.view]).toEqual([false, true, 'side']);
  });
});
