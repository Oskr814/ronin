import { describe, expect, it } from 'vitest';
import { linkCommit } from './commit-link.js';

describe('linkCommit', () => {
  it('links the SHA of the line ronin leaves after a change', () => {
    // The line as domains/chat/change-ops.ts writes it.
    const text = 'Listo.\n\nQuedó en el commit `bb8f6b5`, sin enviar: «Validar el límite».';

    const linked = linkCommit(text, (sha) => `#commit=${sha}`);

    expect(linked).toBe('Listo.\n\nQuedó en el commit [`bb8f6b5`](#commit=bb8f6b5), sin enviar: «Validar el límite».');
  });

  it('leaves any other SHA in the text as it is', () => {
    const text = 'El commit `bb8f6b5` ya estaba en el pull request.';

    const linked = linkCommit(text, (sha) => `#commit=${sha}`);

    expect(linked).toBe(text);
  });
});
