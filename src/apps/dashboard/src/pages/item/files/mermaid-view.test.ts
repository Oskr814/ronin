import { describe, expect, it } from 'vitest';
import { fitted, zoomAt } from './mermaid-view.js';

describe('a Mermaid diagram to look around (#772)', () => {
  it('starts whole and centered with a margin, never bigger than its own size', () => {
    // Act
    const wide = fitted({ w: 1936, h: 500 }, { w: 1000, h: 400 });
    const small = fitted({ w: 300, h: 100 }, { w: 1000, h: 400 });

    // Assert
    expect(wide).toEqual({ scale: 0.5, x: 16, y: 75 });
    expect(small).toEqual({ scale: 1, x: 350, y: 150 });
  });

  it('zooms around the pointer: the point under it stays put, within limits', () => {
    // Arrange
    const at = { scale: 1, x: 0, y: 0 };

    // Act
    const zoomed = zoomAt(at, 2, 100, 50);
    const far = zoomAt(at, 100, 0, 0);

    // Assert
    expect(zoomed).toEqual({ scale: 2, x: -100, y: -50 });
    expect(far.scale).toBe(8);
  });
});
