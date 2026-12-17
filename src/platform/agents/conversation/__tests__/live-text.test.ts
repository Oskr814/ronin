import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveText, type TextPiece } from '../live-text.js';

// An answer's text as it's written: only what was added goes out, in
// pieces the bus takes, and it's saved every so often.

describe('the text of an answer as it comes', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function made() {
    const pieces: TextPiece[] = [];
    const saved: Array<[number, string]> = [];
    const live = new LiveText({ publish: (p) => void pieces.push(p), save: async (n, text) => void saved.push([n, text]) });

    return { live, pieces, saved };
  }

  it('goes out by what was added, from where it goes', () => {
    // Arrange
    const { live, pieces } = made();
    live.start(4);

    // Act
    live.update('Hola');
    vi.advanceTimersByTime(150);
    live.update('Hola a todos');
    vi.advanceTimersByTime(150);

    // Assert
    expect(pieces).toEqual([
      { n: 4, from: 0, add: 'Hola' },
      { n: 4, from: 4, add: ' a todos' },
    ]);
  });

  it('goes in pieces when it is long, and starts again when the agent does', () => {
    // Arrange
    const { live, pieces } = made();
    live.start(1);

    // Act
    live.update('a'.repeat(7_000));
    vi.advanceTimersByTime(150);
    live.update('Otra cosa');
    vi.advanceTimersByTime(150);

    // Assert
    expect(pieces.map((p) => [p.from, p.add.length])).toEqual([
      [0, 3_000],
      [3_000, 3_000],
      [6_000, 1_000],
      [0, 9],
    ]);
  });

  it('is saved every couple of seconds, without the block, and stops with the answer', () => {
    // Arrange
    const { live, pieces, saved } = made();
    live.start(2);

    // Act
    vi.advanceTimersByTime(2_500);
    live.update('Listo <!-- ronin:turn {}');
    vi.advanceTimersByTime(150);
    live.update('Listo. Y más');
    live.end();
    vi.advanceTimersByTime(5_000);

    // Assert
    expect(saved).toEqual([[2, 'Listo']]);
    expect(pieces).toHaveLength(1);
    expect(live.text).toBe('Listo. Y más');
  });
});
