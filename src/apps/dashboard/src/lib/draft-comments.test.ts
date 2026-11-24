// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { clearComments, commentsMessage, draftComments, readyComments, startComment, updateComment, whereInView, type DraftComment } from './draft-comments.js';

// Comments on a spec's draft (#772). Invented spec.

const comment = (over: Partial<DraftComment>): DraftComment => ({
  id: 1,
  file: 'docs/ronin/specs/2026-11-24-descuentos/spec.md',
  at: { mode: 'view', block: 4 },
  where: 'R1, en Requisitos',
  quote: '10 o más unidades',
  kind: 'change',
  text: 'Que diga los tres tramos.',
  editing: false,
  ...over,
});

describe("comments on a spec's draft", () => {
  it('make one message, each with its kind, file and place, the quote apart from what is asked', () => {
    // Arrange
    const list = [comment({}), comment({ id: 2, kind: 'ask', at: { mode: 'code', line: 7 }, where: 'línea 7', quote: '', text: '¿Se puede cerrar el aviso?' })];

    // Act
    const text = commentsMessage(list);

    // Assert
    expect(text).toBe(
      [
        'Comentarios en el borrador (2):',
        '**Pedir un cambio** · `spec.md` · R1, en Requisitos\n> 10 o más unidades\n\nQue diga los tres tramos.',
        '**Pregunta** · `spec.md` · línea 7\n¿Se puede cerrar el aviso?',
      ].join('\n\n'),
    );
  });

  it('wait until written, one being written at a time', () => {
    // Arrange
    const item = 'contoso/contoso#118';
    const at = { file: 'spec.md', where: 'R1', quote: '', kind: 'comment' as const };

    // Act
    startComment(item, { ...at, at: { mode: 'view', block: 1 } });
    startComment(item, { ...at, at: { mode: 'view', block: 2 } });
    const [only] = draftComments(item);
    updateComment(item, only!.id, { text: 'Más corto', editing: false });

    // Assert
    expect(draftComments(item)).toHaveLength(1);
    expect(readyComments(draftComments(item)).map((c) => c.text)).toEqual(['Más corto']);
    clearComments(item);
    expect(draftComments(item)).toEqual([]);
  });

  it('name a rendered block by its requirement and the section it is under', () => {
    // Arrange
    document.body.innerHTML =
      '<div><h2>Requisitos</h2><ul><li><b>R2.</b> Con cupón, el que más descuenta.</li></ul><h2>Decisiones</h2><p>Por producto.</p></div>';

    // Act
    const req = whereInView(document.querySelector('li')!);
    const plain = whereInView(document.querySelector('p')!);
    const heading = whereInView(document.querySelector('h2')!);

    // Assert
    expect(req).toBe('R2, en Requisitos');
    expect(plain).toBe('Decisiones');
    expect(heading).toBe('Requisitos');
  });
});
