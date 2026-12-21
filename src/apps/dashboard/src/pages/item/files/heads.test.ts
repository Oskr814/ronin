// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { expectOwnHead, keepShown, resetHeads, takeArrived, watchHead } from './heads.js';
import type { FilesRead } from './model.js';

// Which head Archivos shows (#955): another one, while it's shown, waits for Recargar.

const read = (headSha: string): FilesRead => ({ data: { pr: 50, author: 'beto-dev', headSha, files: [], threads: [] }, viewed: [], review: null });
const KEY = 'acme/tienda#50';

afterEach(() => resetHeads());

describe('the head Archivos shows', () => {
  it('keeps the one shown while someone looks, and hands over the one that arrived', () => {
    // Arrange
    watchHead(KEY, true);

    // Act
    const first = keepShown(KEY, read('a'), read('b'));
    const again = keepShown(KEY, read('a'), read('b'));
    const taken = takeArrived(KEY);

    // Assert
    expect([first.shown.data.headSha, first.fresh]).toEqual(['a', true]);
    expect([again.shown.data.headSha, again.fresh]).toEqual(['a', false]);
    expect(taken?.data.headSha).toBe('b');
    expect(takeArrived(KEY)).toBeNull();
  });

  it('shows the new one when nobody looks, and on opening what was read a while ago', () => {
    // Arrange
    const away = keepShown(KEY, read('a'), read('b'));
    watchHead(KEY, true, true);

    // Act
    const opening = keepShown(KEY, read('b'), read('c'));
    const after = keepShown(KEY, read('c'), read('d'));

    // Assert
    expect(away.shown.data.headSha).toBe('b');
    expect(opening.shown.data.headSha).toBe('c');
    expect(after.shown.data.headSha).toBe('c');
  });

  it('shows at once the head of the changes the person sent, and the next one waits again', () => {
    // Arrange
    watchHead(KEY, true);
    expectOwnHead(KEY);

    // Act
    const sent = keepShown(KEY, read('a'), read('b'));
    const another = keepShown(KEY, read('b'), read('c'));

    // Assert
    expect([sent.shown.data.headSha, sent.fresh]).toEqual(['b', false]);
    expect(another.shown.data.headSha).toBe('b');
    expect(takeArrived(KEY)?.data.headSha).toBe('c');
  });

  it('gives what arrived when Archivos stops being shown', () => {
    // Arrange
    watchHead(KEY, true);
    keepShown(KEY, read('a'), read('b'));

    // Act
    const next = watchHead(KEY, false);

    // Assert
    expect(next?.data.headSha).toBe('b');
  });
});
