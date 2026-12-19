// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measureToolbar, toolbarHeight } from './toolbarHeight.js';

// A toolbar whose height the test sets, and its observer run by hand.
let height = 48.4;
let resized: () => void = () => {};
const disconnect = vi.fn();
let list: HTMLElement;
let bar: HTMLElement;

beforeEach(() => {
  height = 48.4;
  disconnect.mockClear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(run: () => void) {
        resized = run;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  list = document.createElement('div');
  bar = list.appendChild(document.createElement('div'));
  bar.getBoundingClientRect = () => ({ height }) as DOMRect;
});
afterEach(() => vi.unstubAllGlobals());

describe("Archivos' toolbar, for the headers that stay under it", () => {
  it('gives the list its height, and again when it wraps', () => {
    // Arrange
    measureToolbar(bar);
    const oneRow = toolbarHeight(list);

    // Act
    height = 89.2;
    resized();

    // Assert
    expect(oneRow).toBe(48);
    expect(toolbarHeight(list)).toBe(89);
    expect(list.style.getPropertyValue('--ftool-h')).toBe('89px');
  });

  it('stops reading it once the toolbar goes', () => {
    // Arrange
    const stop = measureToolbar(bar);

    // Act
    stop?.();

    // Assert
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('is one row until it is read', () => {
    // Act
    const unread = toolbarHeight(list);

    // Assert
    expect(unread).toBe(48);
  });
});
