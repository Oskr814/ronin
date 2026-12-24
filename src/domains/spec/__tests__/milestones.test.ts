import { describe, expect, it, vi } from 'vitest';

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();
  return { ...real, config: { ...real.config, dashboard: { ...real.config.dashboard, url: 'https://ronin.example.com/' } } };
});

const { conversationUrl, milestoneComment } = await import('../milestones.js');

describe("a spec's milestones in the tracker", () => {
  it("link the issue's page in the tablero, for a GitHub issue and for another tracker's", () => {
    // Act
    const github = conversationUrl({ item: 'northwind/shoppingcart#41' });
    const linear = conversationUrl({ item: 'tienda/ENG-12' });

    // Assert
    expect(github).toBe('https://ronin.example.com/northwind/shoppingcart/issues/41');
    expect(linear).toBe('https://ronin.example.com/tienda/issues/ENG-12');
  });

  it('say who asked for it, the pull request with its decisions, and who stopped it', () => {
    // Act
    const started = milestoneComment({ kind: 'started', by: 'ana-dev' });
    const pr = milestoneComment({
      kind: 'pr',
      number: 212,
      url: 'https://github.com/northwind/shoppingcart/pull/212',
      decisions: '- ¿Por cliente? → Sí.',
    });
    const stopped = milestoneComment({ kind: 'stopped', by: 'luis-qa' });
    const delegated = milestoneComment({ kind: 'stopped', by: 'luis-qa', delegated: true });
    const closing = milestoneComment({ kind: 'stopped', by: 'luis-qa', closing: true });

    // Assert
    expect(started).toBe('ana-dev pidió el spec de este issue: se está escribiendo.');
    expect(pr).toBe(
      'El spec está en el pull request [#212](https://github.com/northwind/shoppingcart/pull/212), como draft. Aprobarlo arranca las partes.\n\nDecisiones:\n\n- ¿Por cliente? → Sí.',
    );
    expect(stopped).toBe('luis-qa detuvo el spec: el issue vuelve a quedar sin tomar.');
    expect(delegated).toBe('luis-qa detuvo el spec: el issue sigue delegado, bloqueado hasta que se responda lo que preguntó.');
    expect(closing).toBe('luis-qa detuvo el spec para cerrar el issue.');
  });
});
