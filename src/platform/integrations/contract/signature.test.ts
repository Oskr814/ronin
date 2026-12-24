import { describe, expect, it } from 'vitest';
import { withoutSignature } from './signature.js';

// The signature ronin's texts carried in personal mode, until #1394.
describe('withoutSignature', () => {
  it('takes it out wherever it is, and leaves the rest', () => {
    const texts = ['Listo.\n\n---\n🤖 ronin, a pedido de @ana', 'Uno\n\n---\n🤖 ronin\n\nDos', 'Listo.\n\n---\nSin firma'];

    const clean = texts.map(withoutSignature);

    expect(clean).toEqual(['Listo.', 'Uno\n\nDos', 'Listo.\n\n---\nSin firma']);
  });
});
