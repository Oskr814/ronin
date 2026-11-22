import { describe, expect, it } from 'vitest';
import { signature, withFooter, withSignature } from './signature.js';

describe('the visible signature', () => {
  const footer = signature({ login: 'ana', name: 'Ana' });

  it('says who asked, by their account or their name, or just ronin', () => {
    const who = [footer, signature({ login: null, name: 'Beto' }), signature(null)];

    expect(who).toEqual(['🤖 ronin, a pedido de @ana', '🤖 ronin, a pedido de Beto', '🤖 ronin']);
  });

  it('goes once, under a rule, however many times the same text is sent', () => {
    const once = withFooter('Listo.', footer);

    const twice = withFooter(once, footer);

    expect(twice).toBe('Listo.\n\n---\n🤖 ronin, a pedido de @ana');
  });

  it('replaces an older one in a text read back and edited, and keeps any other rule', () => {
    const body = `## Qué cambió\n\nEl total.\n\n---\n🤖 ronin, a pedido de @beto\n\n## Fuera de alcance\n\n---\n\nNada.`;

    const edited = withSignature(body, footer);

    expect(edited).toBe('## Qué cambió\n\nEl total.\n\n## Fuera de alcance\n\n---\n\nNada.\n\n---\n🤖 ronin, a pedido de @ana');
  });
});
