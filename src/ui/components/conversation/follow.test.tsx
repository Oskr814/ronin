// @vitest-environment jsdom
import { useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followEnd, pastEnd, useKeepPlace } from './follow.js';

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

// The column as the chat draws it: the messages, and fixed at the foot the
// bar of changes not sent yet over the box. jsdom doesn't lay out: where
// each one is in view is said by hand.
function column({ last, bar, box }: { last: number; bar: number; box: number }) {
  const scroller = document.createElement('div');
  const conv = document.createElement('section');
  const chat = document.createElement('div');
  const message = document.createElement('div');
  const foot = document.createElement('div');
  const unsent = document.createElement('div');
  const composer = document.createElement('div');

  composer.className = 'chat-composer';
  chat.append(message);
  foot.append(unsent, composer);
  conv.append(chat, foot);
  scroller.append(conv);

  const at = (el: HTMLElement, top: number, bottom: number) => (el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect);

  at(scroller, 0, 1000);
  at(message, last - 60, last);
  at(foot, bar, 1000);
  at(composer, box, 1000);

  return { scroller, chat, message, foot, place: (top: number, bottom: number) => at(message, top, bottom) };
}

// What the observer was given, and a way to say the sizes changed.
function watching() {
  const watched: Element[] = [];
  let changed = () => {};

  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        changed = cb;
      }

      observe(el: Element) {
        watched.push(el);
      }

      disconnect() {}
    },
  );

  return { watched, change: () => changed() };
}

describe('the end of the conversation, over the bar of changes not sent yet', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('counts as hidden what goes under the bar, not only what goes under the box', () => {
    // Arrange
    const { scroller, chat } = column({ last: 870, bar: 840, box: 900 });

    // Act
    const by = pastEnd(scroller, chat);

    // Assert
    expect(by).toBe(30);
  });

  it('brings a message sent under the bar into view', () => {
    // Arrange
    const ro = watching();
    const { scroller, chat, place } = column({ last: 830, bar: 840, box: 900 });
    const stop = followEnd(scroller, chat);
    place(840, 900);

    // Act
    ro.change();

    // Assert
    expect(scroller.scrollTop).toBe(68);
    stop?.();
  });

  it('watches the foot too: the bar coming in covers the end without the messages growing', () => {
    // Arrange
    const ro = watching();
    const { scroller, chat, foot } = column({ last: 830, bar: 840, box: 900 });

    // Act
    const stop = followEnd(scroller, chat);

    // Assert
    expect(ro.watched).toContain(foot);
    stop?.();
  });

  it("stops at the start of ronin's answer, to read a long one from there", () => {
    // Arrange
    const ro = watching();
    const { scroller, chat, message, place } = column({ last: 830, bar: 840, box: 900 });
    message.className = 'msg ai';
    const stop = followEnd(scroller, chat);
    place(300, 2_000);

    // Act
    ro.change();

    // Assert
    expect(scroller.scrollTop).toBe(288);
    stop?.();
  });

  it('moves nothing when how ronin did an answer that ended is opened, and goes to the end when the person writes', () => {
    // Arrange
    const ro = watching();
    const { scroller, chat, message, place } = column({ last: 830, bar: 840, box: 900 });
    message.innerHTML = '<details class="cv-how"><summary>Cómo lo hizo</summary></details>';
    const stop = followEnd(scroller, chat);

    // Act
    message.querySelector('summary')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    place(770, 940);
    ro.change();
    const opened = scroller.scrollTop;
    message.className = 'msg mine';
    ro.change();

    // Assert
    expect(opened).toBe(0);
    expect(scroller.scrollTop).toBe(108);
    stop?.();
  });
});
