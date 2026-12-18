// @vitest-environment jsdom
import { useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useKeepPlace } from './follow.js';

// The earlier messages of the chat or of its spec come in above (#1121):
// what was being read stays where it was.

let keep: () => void = () => {};

function Column({ first }: { first: number }) {
  const scroller = useRef<HTMLDivElement>(null);
  keep = useKeepPlace(scroller, first);

  return <div data-testid="scroller" ref={scroller} />;
}

// jsdom doesn't lay out: the scroller's height is said by hand.
const tall = (el: HTMLElement, height: number) => Object.defineProperty(el, 'scrollHeight', { configurable: true, value: height });

afterEach(cleanup);

describe('the earlier messages, above', () => {
  it('keep in view what was being read when they come', () => {
    // Arrange
    const shown = render(<Column first={5} />);
    const el = shown.getByTestId('scroller');
    tall(el, 1000);
    el.scrollTop = 40;
    act(() => keep());

    // Act
    tall(el, 1600);
    shown.rerender(<Column first={1} />);

    // Assert
    expect(el.scrollTop).toBe(640);
  });

  it('leave the scroll alone when nothing was asked for', () => {
    // Arrange
    const shown = render(<Column first={5} />);
    const el = shown.getByTestId('scroller');
    tall(el, 1000);
    el.scrollTop = 40;

    // Act
    tall(el, 1600);
    shown.rerender(<Column first={6} />);

    // Assert
    expect(el.scrollTop).toBe(40);
  });
});
