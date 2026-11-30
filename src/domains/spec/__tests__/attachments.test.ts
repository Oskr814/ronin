import { describe, expect, it } from 'vitest';
import { MAX_BYTES, refusalOf, safeName } from '../attachments.js';

describe("a spec's attachments", () => {
  it('take images, PDF and text, up to five of 10 MB', () => {
    // Arrange
    const ok = [
      { name: 'captura.PNG', size: 1000 },
      { name: 'notas.md', size: 10 },
      { name: 'datos.csv', size: MAX_BYTES },
    ];

    // Act
    const refused = refusalOf(ok);

    // Assert
    expect(refused).toBeNull();
  });

  it('refuse another type, a file too big, or too many', () => {
    // Act
    const type = refusalOf([{ name: 'app.exe', size: 10 }]);
    const big = refusalOf([{ name: 'video.gif', size: MAX_BYTES + 1 }]);
    const many = refusalOf(Array.from({ length: 6 }, (_, i) => ({ name: `${i}.png`, size: 1 })));

    // Assert
    expect(type).toContain('no se puede adjuntar');
    expect(big).toContain('pesa más de 10 MB');
    expect(many).toBe('Se adjuntan hasta 5 archivos por mensaje.');
  });

  it('keep a plain name, with its extension', () => {
    // Act
    const name = safeName('../Captura de pantalla — carrito.PNG');

    // Assert
    expect(name).toBe('Captura-de-pantalla-carrito.png');
  });
});
