// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollToStay } from './scrollToStay.js';

// A card whose place on screen the test moves, and the frames run by hand.
let frames: FrameRequestCallback[] = [];
let top = 0;
let card: HTMLElement;
const scrolled = vi.fn(() => {
  top = 48;
});
const runFrames = (n: number) => {
  for (let i = 0; i < n; i++) for (const frame of frames.splice(0)) frame(0);
};

beforeEach(() => {
  frames = [];
  top = 900;
  scrolled.mockClear();
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = [];
  });
  card = document.body.appendChild(document.createElement('section'));
  card.scrollIntoView = scrolled;
  card.getBoundingClientRect = () => ({ top }) as DOMRect;
});
afterEach(() => {
  card.remove();
  vi.unstubAllGlobals();
});

describe('scrollToStay (#1077)', () => {
  it('goes back to the file when the cards above it take their real height', () => {
    scrollToStay(card);
    runFrames(2);

    top = 400;
    runFrames(1);

    expect(scrolled).toHaveBeenCalledTimes(2);
    expect(top).toBe(48);
  });

  it('stops once nothing moves', () => {
    scrollToStay(card);

    runFrames(60);

    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);
  });

  it('leaves the view to the person as soon as they scroll', () => {
    scrollToStay(card);

    dispatchEvent(new Event('wheel'));
    top = 400;
    runFrames(5);

    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(top).toBe(400);
  });
});
