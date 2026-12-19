import { describe, expect, it } from 'vitest';
import { prototypeText, type PrototypeAsk } from '../prototype-text.js';

const ASK: PrototypeAsk = {
  n: 1,
  file: 'docs/ronin/specs/2026-12-10-caja/assets/prototipo-1.html',
  specDir: 'docs/ronin/specs/2026-12-10-caja',
  instruction: 'La pantalla de cobro',
  requestedBy: 'ana-dev',
  version: 0,
  appName: 'web',
  design: 'DESIGN.md',
  appPath: 'apps/web',
};

// What the prototype's agent is told (#931): a new one looks like the app,
// inside its layout; a change only touches what's asked.
describe('prototypeText', () => {
  it('asks a new prototype for the whole design guide and the app around the screen', () => {
    // Act
    const text = prototypeText(ASK);

    // Assert
    expect(text).toContain('Sigue la guía de diseño de la aplicación, DESIGN.md: léela entera antes de escribir.');
    expect(text).toContain('lee en su código (en apps/web/) el layout (encabezado, menú de navegación) y la pantalla que cambia el spec');
  });

  it("doesn't ask a change to read the app again", () => {
    // Act
    const text = prototypeText({ ...ASK, version: 2 });

    // Assert
    expect(text).toContain('Cambia el prototipo 1');
    expect(text).not.toContain('el layout');
    expect(text).not.toContain('CONVERSACION');
  });

  it('gives what was said in the conversation apart from what is asked for', () => {
    // Act
    const text = prototypeText({ ...ASK, version: 2, talk: 'ana-dev:\nEl total va arriba' });

    // Assert
    expect(text).toContain('<<<CONVERSACION\nana-dev:\nEl total va arriba\nCONVERSACION>>>');
    expect(text.indexOf('CONVERSACION>>>')).toBeLessThan(text.indexOf('<<<PEDIDO'));
  });
});
