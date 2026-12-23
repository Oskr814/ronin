// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { liveTextArrived, useLiveText } from './spec-live.js';

afterEach(cleanup);

const comes = (session: string, from: number, add: string) => act(() => liveTextArrived({ session, n: 1, from, add }));

describe("the text of ronin's answer as it's written", () => {
  it('starts over when it says something else, and what was saved before does not bring the old one back', () => {
    // Arrange
    const { result, rerender } = renderHook(({ saved }) => useLiveText('s1', 1, saved), { initialProps: { saved: '' } });
    comes('s1', 0, 'Reviso el carrito y sus cupones.');

    // Act
    comes('s1', 0, 'Corrijo');
    rerender({ saved: 'Reviso el carrito' });
    const behind = result.current;
    comes('s1', 7, ' el total.');

    // Assert
    expect(behind).toBe('Corrijo');
    expect(result.current).toBe('Corrijo el total.');
  });

  it('takes what was saved when the bus missed it, and goes on from there', () => {
    // Arrange
    const { result, rerender } = renderHook(({ saved }) => useLiveText('s2', 1, saved), { initialProps: { saved: '' } });
    comes('s2', 0, 'Reviso el carrito.');

    // Act
    rerender({ saved: 'Corrijo el total' });
    const saved = result.current;
    comes('s2', 16, ' con cupones.');

    // Assert
    expect(saved).toBe('Corrijo el total');
    expect(result.current).toBe('Corrijo el total con cupones.');
  });
});
