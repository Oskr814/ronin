import { describe, expect, it } from 'vitest';
import { isAnswer, paced } from './pace.js';

const at = (text: string) => ({ text, at: 1_000 });

describe('what ronin says while it works, at the pace it can be read', () => {
  it('leaves each phrase the time to read it, and then goes to the last one that came', () => {
    // Arrange
    const shown = at('Reviso el carrito.');

    // Act
    const early = paced(shown, 'Corrijo el total.', 1_400);
    const later = paced(shown, 'Actualizo el test.', 3_500);

    // Assert
    expect(early).toEqual({ shown, wait: 2_100 });
    expect(later).toEqual({ shown: { text: 'Actualizo el test.', at: 3_500 }, wait: null });
  });

  it('goes on at once with the same phrase, and with the answer', () => {
    // Arrange
    const answer = 'El total quedó corregido.\n\n- Suma los cupones.';

    // Act
    const more = paced(at('Reviso el'), 'Reviso el carrito.', 1_100);
    const ended = paced(at('Reviso el carrito.'), answer, 1_100);

    // Assert
    expect(more.shown).toEqual(at('Reviso el carrito.'));
    expect(ended.shown).toEqual({ text: answer, at: 1_100 });
    expect([isAnswer(answer), isAnswer('Reviso el carrito.')]).toEqual([true, false]);
  });
});
