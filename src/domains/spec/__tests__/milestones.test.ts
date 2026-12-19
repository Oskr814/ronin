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
    // Arrange
    const session = { item: 'tienda/ENG-12' };

    // Act
    const started = milestoneComment(session, { kind: 'started', by: 'ana-dev' });
    const pr = milestoneComment(session, {
      kind: 'pr',
      number: 212,
      url: 'https://github.com/northwind/shoppingcart/pull/212',
      decisions: '- ¿Por cliente? → Sí.',
    });
    const stopped = milestoneComment(session, { kind: 'stopped', by: 'luis-qa' });
    const delegated = milestoneComment(session, { kind: 'stopped', by: 'luis-qa', delegated: true });
    const closing = milestoneComment(session, { kind: 'stopped', by: 'luis-qa', closing: true });

    // Assert
    expect(started).toBe(
      'ana-dev pidió el spec de este issue. ronin lo conversa con el equipo en el tablero mientras lo escribe: [ver la conversación](https://ronin.example.com/tienda/issues/ENG-12).',
    );
    expect(pr).toBe(
      'El spec está en el pull request [#212](https://github.com/northwind/shoppingcart/pull/212), como draft. Aprobarlo arranca las slices.\n\nDecisiones:\n\n- ¿Por cliente? → Sí.',
    );
    expect(stopped).toBe('luis-qa detuvo el spec: el issue vuelve a quedar sin tomar.');
    expect(delegated).toBe('luis-qa detuvo el spec: el issue sigue delegado a ronin, bloqueado hasta que se responda lo que preguntó.');
    expect(closing).toBe('luis-qa detuvo el spec para cerrar el issue.');
  });
});
