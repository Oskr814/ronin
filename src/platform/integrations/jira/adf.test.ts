import { describe, expect, it } from 'vitest';
import { adfToMarkdown, markdownToAdf, type AdfNode } from './adf.js';

describe('ADF', () => {
  it('reads back the Markdown ronin writes, as it was', () => {
    const markdown = [
      '## Qué cambia',
      'El reporte sale en **CSV** y en `PDF`, con [el detalle](https://example.com/detalle).\nUna línea más.',
      '- Uno\n- Dos\n  - Dos y medio\n- Tres',
      '1. Primero\n2. Segundo',
      '> Lo pidió una persona\n> del equipo',
      '```ts\nconst total = 1;\n```',
      '---',
      'Ver https://example.com/pedido y *cursiva*.',
    ].join('\n\n');

    const adf = markdownToAdf(markdown);

    expect(adf).toMatchObject({ type: 'doc', version: 1 });
    expect(adf.content.map((n) => n.type)).toEqual(['heading', 'paragraph', 'bulletList', 'orderedList', 'blockquote', 'codeBlock', 'rule', 'paragraph']);
    expect(adfToMarkdown(adf)).toBe(markdown);
  });

  it('writes an empty description as an empty document', () => {
    expect(markdownToAdf('')).toEqual({ type: 'doc', version: 1, content: [] });
    expect(adfToMarkdown(markdownToAdf(''))).toBe('');
  });

  it('reads what a person writes in JIRA as text: a mention, an image, a card, a table', () => {
    const doc: AdfNode = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { id: 'acc-1', text: '@Beto' } },
            { type: 'text', text: ' mira ' },
            { type: 'inlineCard', attrs: { url: 'https://example.com/x' } },
          ],
        },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'img-1', alt: 'captura.png' } }] },
        {
          type: 'table',
          content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Total' }] }] }] }],
        },
      ],
    };

    expect(adfToMarkdown(doc)).toBe('@Beto mira https://example.com/x\n\n![captura.png](img-1)\n\n| Total |');
  });

  it('reads a description of the old API, a string, as it is; none as empty', () => {
    expect(adfToMarkdown('Texto plano')).toBe('Texto plano');
    expect(adfToMarkdown(null)).toBe('');
  });
});
