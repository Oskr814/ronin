import { describe, expect, it } from 'vitest';
import { splitMid } from './MidName.js';

describe('a long file name cut in the middle (#960)', () => {
  it('keeps its end, with the extension, and cuts from its head', () => {
    // Arrange
    const name = 'list-completed-tasks-with-pagination.js';

    // Act
    const parts = splitMid(name);

    // Assert
    expect(parts).toEqual(['list-completed-tasks-with-p', 'agination.js']);
    expect(parts.join('')).toBe(name);
  });

  it('leaves a short name whole', () => {
    // Arrange
    const name = 'app.test.js';

    // Act
    const parts = splitMid(name);

    // Assert
    expect(parts).toEqual(['', 'app.test.js']);
  });
});
