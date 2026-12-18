import { describe, expect, it } from 'vitest';
import { changeChips, changedSections, draftOf, sectionAnchor, UNDEFINED_YET } from './spec-draft.js';

// The draft by its sections (#1086): the four always, the rest after.

describe('draftOf', () => {
  it('has the four sections with nothing written yet', () => {
    const sections = draftOf(null);

    expect(sections.map((s) => [s.title, s.body])).toEqual([
      ['Lo que se busca', null],
      ['Alcance', null],
      ['Criterios de aceptación', null],
      ['Preguntas abiertas', null],
    ]);
    expect(UNDEFINED_YET).toBe('Sin definir todavía: sale de la conversación.');
  });

  it('takes each section by its title, and the rest after, in order', () => {
    const text = [
      '# Puntos por compra',
      '',
      '## Alcance',
      'Solo la tienda web.',
      '',
      '## Lo que se busca',
      'Que cada compra sume puntos.',
      '',
      '## Decisiones',
      '- Por cliente (ronin).',
      '',
      '```md',
      '## No es una sección',
      '```',
    ].join('\n');

    const sections = draftOf(text);

    expect(sections.map((s) => s.title)).toEqual(['Lo que se busca', 'Alcance', 'Criterios de aceptación', 'Preguntas abiertas', 'Decisiones']);
    expect(sections[0]!.body).toBe('Que cada compra sume puntos.');
    expect(sections[2]!.body).toBeNull();
    expect(sections[4]!.body).toContain('## No es una sección');
  });

  it('marks the ones the last answer changed, however ronin wrote their titles', () => {
    const text = '## Lo que se busca\nA.\n\n## Criterios de aceptacion\nR1.';

    const sections = draftOf(
      text,
      changedSections([
        { file: 'spec.md', section: 'Criterios de aceptación' },
        { file: 'design.md', section: 'Alcance' },
      ]),
    );

    expect(sections.filter((s) => s.changed).map((s) => s.title)).toEqual(['Criterios de aceptación']);
    expect(sections[2]!.body).toBe('R1.');
  });

  it('reads a spec written before these sections: its first paragraph is what is sought', () => {
    const text = '# Cupones\n\nUn código de cupón en el checkout.\n\n## Requisitos\nR1.';

    const sections = draftOf(text);

    expect(sections[0]!.body).toBe('Un código de cupón en el checkout.');
    expect(sections.at(-1)!.title).toBe('Requisitos');
  });
});

describe('changeChips', () => {
  it("lists only the draft's sections, once each in its order, and one Diseño for all of design.md (#959)", () => {
    const changed = [
      { file: 'spec.md', section: 'Criterios de aceptacion' },
      { file: 'spec.md', section: 'Lo que se busca' },
      { file: 'spec.md', section: 'Decisiones' },
      { file: 'spec.md', section: 'Escenarios' },
      { file: 'spec.md', section: 'Lo que se busca' },
      { file: 'spec.md', section: 'Slices' },
      { file: 'design.md', section: 'Modelo de datos' },
      { file: 'design.md', section: 'API' },
      { file: 'design.md', section: null },
      { file: 'prototype/index.html', section: null },
    ];

    const chips = changeChips(changed);

    expect(chips).toEqual([
      { kind: 'section', title: 'Lo que se busca' },
      { kind: 'section', title: 'Criterios de aceptación' },
      { kind: 'section', title: 'Slices' },
      { kind: 'design' },
    ]);
  });

  it('has nothing to list when the answer changed none of them', () => {
    const chips = changeChips([{ file: 'spec.md', section: 'Decisiones' }]);

    expect(chips).toEqual([]);
  });
});

describe('sectionAnchor', () => {
  it('is the same for a title with or without its accents', () => {
    const anchors = [sectionAnchor('Criterios de aceptación'), sectionAnchor('criterios de aceptacion:')];

    expect(anchors).toEqual(['spec-sec-criterios-de-aceptacion', 'spec-sec-criterios-de-aceptacion']);
  });
});
