import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCart } from '../src/import.js';

test('lee cada línea del archivo', () => {
  assert.deepEqual(parseCart('Taza;12,50;2\nPlato;8;1\n'), {
    lines: [
      { name: 'Taza', price: 1250, quantity: 2 },
      { name: 'Plato', price: 800, quantity: 1 },
    ],
  });
});
