import { describe, it, expect, vi } from 'vitest';

vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-bot' } }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { renderPrototypeComment, renderPrototypeFailed } = await import('../issue-prototype.js');

const result = {
  appName: 'backoffice',
  resumen: 'Ensancha el modal de pedidos a 960 px en `OrdersModal.tsx`.',
  antes: [{ url: 'https://ejemplo.test/antes-1.png', nota: 'El modal hoy', viewport: 'desktop' as const }],
  despues: [{ url: 'https://ejemplo.test/despues-1.png', nota: 'Más ancho', viewport: 'mobile' as const }],
  patch: 'diff --git a/x b/x\n+ancho',
};

describe('renderPrototypeComment', () => {
  it('shows each pair, the draft diff folded, and how to go on', () => {
    const body = renderPrototypeComment(result, 'ronin-bot');

    expect(body).toContain('### Prototipo en `backoffice`');
    expect(body).toContain('Ensancha el modal');
    expect(body).toContain('**Antes**: El modal hoy');
    expect(body).toContain('<img src="https://ejemplo.test/despues-1.png" alt="Más ancho" width="320">');
    expect(body).toContain('<details><summary>Cambio borrador usado para el después</summary>');
    expect(body).toContain('`@ronin-bot /prototype backoffice <qué cambiar>`');
    expect(body).not.toContain('desde el tablero');
  });

  it('says who asked from the tablero, and leads with the message, the team part folded', () => {
    const body = renderPrototypeComment(
      { ...result, mensaje: 'El modal ahora entra entero.', decidir: ['¿También en el de clientes?'] },
      'ronin-bot',
      'ana-dev',
    );

    expect(body).toContain('_Lo pidió ana-dev desde el tablero._');
    expect(body.indexOf('El modal ahora entra entero.')).toBeLessThan(body.indexOf('<details><summary>Para el equipo</summary>'));
    expect(body).toContain('- ¿También en el de clientes?');
  });

  it('cuts a diff too long for a comment', () => {
    const body = renderPrototypeComment({ ...result, patch: 'x'.repeat(50_000) }, 'ronin-bot');

    expect(body).toContain('… (recortado)');
    expect(body.length).toBeLessThan(45_000);
  });
});

describe('renderPrototypeFailed', () => {
  it('says why in its first line only', () => {
    expect(renderPrototypeFailed('backoffice', 'la app no levantó\nstack…')).toBe('No pude hacer el prototipo en `backoffice`: la app no levantó');
  });
});
