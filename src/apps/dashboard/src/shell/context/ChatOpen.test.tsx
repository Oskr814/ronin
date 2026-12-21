// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatOpen } from './ChatOpen.js';

// The chat's button out of the way (#1237): it hides while the page
// scrolls down and comes back when it scrolls up or reaches its end.

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

// A page's scroller, 2000 px of content in 500.
function page() {
  const center = document.createElement('main');
  center.id = 'center';
  const scroller = document.createElement('div');
  Object.defineProperty(scroller, 'scrollHeight', { value: 2000 });
  Object.defineProperty(scroller, 'clientHeight', { value: 500 });
  center.append(scroller);
  document.body.append(center);

  return scroller;
}

function scrollTo(scroller: HTMLElement, y: number) {
  act(() => {
    scroller.scrollTop = y;
    fireEvent.scroll(scroller);
  });
}

const away = () => screen.getByRole('button', { name: 'Mostrar el chat' }).classList.contains('away');

describe('the chat button', () => {
  it('hides while the page scrolls down, and comes back when it scrolls up', () => {
    // Arrange
    const scroller = page();
    render(<ChatOpen unread={false} where="item|a" onOpen={() => {}} />);

    // Act
    scrollTo(scroller, 300);
    const down = away();
    scrollTo(scroller, 200);

    // Assert
    expect(down).toBe(true);
    expect(away()).toBe(false);
  });

  it('comes back at the end of the page, and on another page', () => {
    // Arrange
    const scroller = page();
    const view = render(<ChatOpen unread={false} where="item|a" onOpen={() => {}} />);

    // Act
    scrollTo(scroller, 300);
    scrollTo(scroller, 1500);
    const end = away();
    scrollTo(scroller, 1400);
    scrollTo(scroller, 1450);
    const scrolledDown = away();
    view.rerender(<ChatOpen unread={false} where="item|b" onOpen={() => {}} />);

    // Assert
    expect(end).toBe(false);
    expect(scrolledDown).toBe(true);
    expect(away()).toBe(false);
  });

  it("doesn't move with the sidebar's scroll", () => {
    // Arrange
    page();
    const tree = document.createElement('div');
    document.body.append(tree);
    render(<ChatOpen unread={true} where="item|a" onOpen={() => {}} />);

    // Act
    scrollTo(tree, 300);

    // Assert
    expect(away()).toBe(false);
    expect(document.querySelector('.chat-open .unr')).not.toBeNull();
  });
});
