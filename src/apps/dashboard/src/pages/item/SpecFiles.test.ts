// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { addedText } from './files/SpecFiles.js';

describe("a new file of a spec's draft", () => {
  it('is the lines its patch adds', () => {
    // Act
    const text = addedText('@@ -0,0 +1,3 @@\n+# Diseño\n+\n+```mermaid');

    // Assert
    expect(text).toBe('# Diseño\n\n```mermaid');
  });
});
