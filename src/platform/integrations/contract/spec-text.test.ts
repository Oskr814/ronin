import { describe, expect, it } from 'vitest';
import { specText } from './spec-text.js';

describe("a spec approved in ronin as a tracker's text (#1141)", () => {
  it('links to it and has its spec.md without its title', () => {
    // Act
    const text = specText({
      title: 'Descuentos',
      summary: '',
      link: 'https://ronin.example.test/x',
      files: [{ path: 'spec.md', content: '# Descuentos\n\nR1. Por cliente.\n' }],
    });

    // Assert
    expect(text).toBe('[El spec, aprobado en ronin](https://ronin.example.test/x)\n\nR1. Por cliente.');
  });

  it("cuts a spec that doesn't fit, which the link has whole", () => {
    // Act
    const text = specText({ title: 'Largo', summary: '', link: '', files: [{ path: 'spec.md', content: 'x'.repeat(60_000) }] });

    // Assert
    expect(text.length).toBeLessThan(50_100);
    expect(text.endsWith('…\n\n_El spec sigue en ronin._')).toBe(true);
  });
});
