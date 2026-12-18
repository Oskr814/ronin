import { describe, expect, it } from 'vitest';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { slashItems, slashMatches, slashOf } from './Slash.js';

// The skills with «/» in the chat's box (#1079), and what the session is
// asked for besides them, with invented data.

const view = (id: string | null, context = { compact: true, clear: true }) =>
  ({
    id,
    options: {
      skills: [
        { name: 'review-pr', description: 'Revisar el cambio', changes: false },
        { name: 'fix-ci', description: 'Arreglar los checks que fallan', changes: true },
      ],
      context,
    },
  }) as unknown as ChatView;

describe("the chat box's «/»", () => {
  it('lists the skills, then Compactar and Limpiar when the session can', () => {
    // Arrange
    const items = slashItems(view('c1', { compact: true, clear: false }));

    // Act
    const names = items.map((s) => s.name);

    // Assert
    expect(names).toEqual(['review-pr', 'fix-ci', 'compact']);
    expect(slashItems(view(null)).map((s) => s.name)).toEqual(['review-pr', 'fix-ci']);
  });

  it('narrows the list while only «/» and a word are written', () => {
    // Arrange
    const items = slashItems(view('c1'));

    // Act
    const matched = slashMatches('/chec', items);

    // Assert
    expect(matched?.map((s) => s.name)).toEqual(['fix-ci']);
    expect(slashMatches('/review-pr y algo', items)).toBeNull();
    expect(slashMatches('hola', items)).toBeNull();
  });

  it('reads a message that starts with a skill, and leaves alone one that names none', () => {
    // Arrange
    const items = slashItems(view('c1'));

    // Act
    const asked = slashOf('/review-pr  mira el carrito\ny el envío', items);

    // Assert
    expect(asked).toMatchObject({ item: { name: 'review-pr' }, rest: 'mira el carrito\ny el envío' });
    expect(slashOf('/clear', items)).toMatchObject({ item: { ask: 'fresh' }, rest: '' });
    expect(slashOf('/otra cosa', items)).toBeNull();
  });
});
