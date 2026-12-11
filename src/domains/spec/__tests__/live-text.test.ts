import { describe, expect, it } from 'vitest';
import { shownText } from '../live-text.js';

describe("the text of ronin's answer as it's written (#931)", () => {
  it('shows a short line it says between two steps', () => {
    // Act
    const shown = shownText('Sigo con b.txt.');

    // Assert
    expect(shown).toBe('Sigo con b.txt.');
  });

  it('shows an answer up to the block the tablero reads and does not show', () => {
    // Arrange
    const answer = `${'Encontré el carrito y el descuento. '.repeat(3)}\n\nLa pregunta: ¿se acumula?`;

    // Act
    const shown = shownText(`${answer}\n<!-- ronin:turn {"suggestions": [`);

    // Assert
    expect(shown).toBe(answer);
  });

  it('shows a short answer once it has more than one line', () => {
    // Act
    const shown = shownText('Listo.\n\nSigue la pregunta');

    // Assert
    expect(shown).toBe('Listo.\n\nSigue la pregunta');
  });
});
