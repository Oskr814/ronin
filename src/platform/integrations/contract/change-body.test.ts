import { describe, it, expect } from 'vitest';
import {
  closingRefs,
  commentQuestions,
  HELP_FOOTER_MARKER,
  issueQuestions,
  openQuestions,
  questionsIn,
  reviewSaysSomething,
  visibleMarkdown,
} from './change-body.js';

describe('visibleMarkdown', () => {
  it('is empty when the text is only an HTML comment', () => {
    expect(visibleMarkdown('<!-- review-bot:full-review:abc -->')).toBe('');
    expect(visibleMarkdown('  <!-- x -->\n')).toBe('');
  });

  it('keeps the words around a hidden marker', () => {
    expect(visibleMarkdown('LGTM! 🚀\n<!-- pipeline: https://example.com/job/1 -->\n')).toBe('LGTM! 🚀');
  });
});

describe('reviewSaysSomething', () => {
  it('drops a comment-only review whose body is an HTML comment', () => {
    expect(reviewSaysSomething('<!-- marker -->', 'COMMENTED')).toBe(false);
  });

  it('keeps words around a hidden marker, and a decision without a body', () => {
    expect(reviewSaysSomething('LGTM\n<!-- marker -->', 'COMMENTED')).toBe(true);
    expect(reviewSaysSomething('', 'APPROVED')).toBe(true);
  });
});

describe('openQuestions', () => {
  it('reads the «Preguntas» section up to the next one', () => {
    const body = '## Decisiones propias\nNinguna.\n\n## Preguntas\n1. ¿Se cobra el envío?\n2. ¿Cuántos días?\n\n## Fuera de alcance\nNada.';
    expect(openQuestions(body)).toBe('1. ¿Se cobra el envío?\n2. ¿Cuántos días?');
  });

  it('stops at the help footer when it is the last section', () => {
    expect(openQuestions(`## Preguntas\n1. ¿Sí?\n\n${HELP_FOOTER_MARKER}\n| comando |`)).toBe('1. ¿Sí?');
  });

  it('is empty without the section, or with nothing in it', () => {
    expect(openQuestions('## Qué cambió\nAlgo.')).toBe('');
    expect(openQuestions('## Preguntas\n\n## Fuera de alcance\nNada.')).toBe('');
  });

  it('leaves out the hidden options, so a section with only them has no questions', () => {
    expect(openQuestions('## Preguntas\n1. ¿Sí?\n   <!-- ronin:opciones ["Sí", "No"] -->\n')).toBe('1. ¿Sí?');
    expect(openQuestions('## Preguntas\n<!-- ronin:opciones ["Sí"] -->\n\n## Fuera de alcance')).toBe('');
  });
});

describe('questionsIn', () => {
  // #740: in a repo with a template, the questions go right before the folded block.
  it('stops at the folded «Cómo probar», whose steps are not questions', () => {
    const body = '## Preguntas\n1. ¿Se cobra el envío?\n\n<details><summary>Cómo probar</summary>\n\n**Pasos:**\n1. Abrir /pedidos.\n\n</details>';

    expect(questionsIn(body)).toEqual([{ text: '¿Se cobra el envío?', options: [] }]);
    expect(openQuestions(body)).toBe('1. ¿Se cobra el envío?');
  });

  it('goes on after any other folded block, so no open question is lost', () => {
    const body =
      '## Preguntas\n<details>\n<summary>Contexto</summary>\n\nAlgo.\n\n</details>\n\n1. ¿Se cobra el envío?\n\n<details>\n<summary>Cómo probar</summary>\n\n1. Abrir /pedidos.\n\n</details>';

    expect(questionsIn(body)).toEqual([{ text: '¿Se cobra el envío?', options: [] }]);
  });

  it('reads each question with the options hidden under it', () => {
    const body = [
      '## Preguntas',
      '',
      '1. ¿Se cobra el envío en pedidos de más de $50? Hoy no se cobra.',
      '   <!-- ronin:opciones ["Sí, se cobra siempre", "No, sigue gratis"] -->',
      '2. ¿Cuántos días dura la reserva?',
      '   Lo pide el issue pero no dice cuánto.',
      '',
      '## Fuera de alcance',
      '- Nada.',
    ].join('\n');
    expect(questionsIn(body)).toEqual([
      { text: '¿Se cobra el envío en pedidos de más de $50? Hoy no se cobra.', options: ['Sí, se cobra siempre', 'No, sigue gratis'] },
      { text: '¿Cuántos días dura la reserva?\nLo pide el issue pero no dice cuánto.', options: [] },
    ]);
  });

  it('has no options when the hidden block does not read, and no questions without the section', () => {
    expect(questionsIn('## Preguntas\n1. ¿Sí?\n   <!-- ronin:opciones [roto -->')).toEqual([{ text: '¿Sí?', options: [] }]);
    expect(questionsIn('## Qué cambió\n1. Algo.')).toEqual([]);
  });
});

describe("an issue's questions (#660)", () => {
  const asked = (n: string) => `Encontré esto.\n\n## Preguntas\n\n1. ¿${n}?\n   <!-- ronin:opciones ["Sí", "No"] -->\n`;

  it("reads the ones ronin asked in its latest comment with them, not a person's «Preguntas»", () => {
    const comments = [{ body: asked('Primera') }, { body: asked('Cuántos usuarios') }, { body: '## Preguntas\n\n1. ¿Y esto?' }];

    const questions = commentQuestions(comments);

    expect(questions).toEqual([{ text: '¿Cuántos usuarios?', options: ['Sí', 'No'] }]);
  });

  it("puts the body's first, a spike's, up to its next section, then the comment's", () => {
    const body = `El pedido.\n\n## Contexto adicional (spike)\n\n### Dónde está hoy\n\nEn auth.\n\n${asked('Cuentan los pacientes')}\n## Slices\n\n- [ ] Slice 1: Fix — PR: #9`;

    const questions = issueQuestions(body, [{ body: asked('Se excluyen los demo') }]);

    expect(questions.map((q) => q.text)).toEqual(['¿Cuentan los pacientes?', '¿Se excluyen los demo?']);
  });
});

describe('closingRefs', () => {
  it("finds GitHub's closing keywords, in any form and anywhere", () => {
    expect(closingRefs('Closes #515 (slice 1 de 12)\n\n## Qué cambió')).toEqual(['#515']);
    expect(closingRefs('Arregla algo.\nfixes: #3, y Resolved acme/app#7. Closed #3')).toEqual(['#3', 'acme/app#7']);
  });

  it('ignores a plain mention or a keyword without an issue', () => {
    expect(closingRefs('Parte de #515. Ver #12; el fix del cierre. Fixes the closing modal.')).toEqual([]);
  });
});
