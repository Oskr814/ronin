import { describe, expect, it } from 'vitest';
import { startRef } from '../branch.js';

describe("where a spec's branch starts", () => {
  it('takes the branch from origin only when this session pushed it', () => {
    // Arrange
    const at = (onOrigin: boolean, published: boolean) => startRef({ branch: 'ronin/593/spec', onOrigin, published, baseRef: 'main' });

    // Act
    const refs = [at(true, true), at(true, false), at(false, false)];

    // Assert
    expect(refs).toEqual(['origin/ronin/593/spec', 'origin/main', 'origin/main']);
  });

  it('keeps a base that already names origin', () => {
    // Act
    const ref = startRef({ branch: 'ronin/1/spec', onOrigin: false, published: false, baseRef: 'origin/develop' });

    // Assert
    expect(ref).toBe('origin/develop');
  });
});
