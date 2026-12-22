// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { saidText } from './model.js';

// What approving a spec says it leaves in its tracker (#1141): what groups its parts, with the spec in it.
describe('approving a spec', () => {
  const approve = { id: 'spec-approve', opens: 'spec-approve' } as never;
  const said = (tracker: string) => saidText(approve, { me: 'ana-dev', tracker, pr: 'pull request', repo: 'acme/tienda', typed: '' });

  it('names the project of Linear, the epic of JIRA and the issue of GitHub', () => {
    // Act
    const texts = ['Linear', 'JIRA', 'GitHub'].map(said);

    // Assert
    expect(texts[0]).toBe(
      'Como ana-dev, lo apruebas: queda fijo. ronin crea un proyecto en Linear con el spec en sus documentos, pasa el issue al proyecto y arma ahí sus partes, una por sub-issue',
    );
    expect(texts[1]).toContain('crea en JIRA el épico de sus partes, con el spec en su descripción');
    expect(texts[2]).toContain('deja el spec al final del issue y arma sus partes en GitHub');
  });
});

// Delegating an issue of another tracker: its context is commented there, by the connection's account.
describe('delegating an issue of another tracker', () => {
  const assign = { id: 'assign' } as never;
  const said = (typed: string) => saidText(assign, { me: 'ana-dev', tracker: 'Jira', pr: 'pull request', repo: 'acme/tienda', typed });

  it('says that the context goes out as a comment, only when there is one', () => {
    // Act
    const [without, withContext] = ['', 'Solo el carrito'].map(said);

    // Assert
    expect(without).toBe('Se lo delegas a ronin como ana-dev: Jira lo muestra delegado, sin comentario');
    expect(withContext).toBe('Se lo delegas a ronin como ana-dev: Jira lo muestra delegado, con el contexto como comentario, a pedido tuyo');
  });
});
