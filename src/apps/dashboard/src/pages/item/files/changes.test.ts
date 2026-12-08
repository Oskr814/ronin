// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { currentRound, proposedMessage, type ChangesView, type PrChange } from './changes.js';

const change = (id: string, status: PrChange['status'], subject: string | null = null): PrChange => ({
  id,
  headSha: 'aaa111',
  path: null,
  from: null,
  to: null,
  quote: '',
  request: `Pedido ${id}`,
  status,
  reply: null,
  subject,
  commitSha: null,
  files: [],
  error: null,
  askedBy: 'ana-dev',
  askedAt: '2026-12-08T00:00:00.000Z',
  page: null,
  pick: null,
  questionId: null,
});

describe("the changes asked of a PR's companion, in the tablero", () => {
  it('shows the round since the last one sent', () => {
    // Arrange
    const view: ChangesView = {
      changes: [change('1', 'sent'), change('2', 'discarded'), change('3', 'done'), change('4', 'working')],
      actions: [],
      owner: 'ana-dev',
      keepsAt: null,
    };

    // Act
    const round = currentRound(view);

    // Assert
    expect(round.map((c) => c.id)).toEqual(['3', '4']);
  });

  it('proposes the subject for one change, and a list for several', () => {
    // Act
    const one = proposedMessage([change('1', 'done', 'Botón naranja')]);
    const two = proposedMessage([change('1', 'done', 'Botón naranja'), change('2', 'done')]);

    // Assert
    expect(one).toBe('Botón naranja');
    expect(two).toBe('Cambios pedidos desde el tablero\n\n- Botón naranja\n- Pedido 2');
  });
});
