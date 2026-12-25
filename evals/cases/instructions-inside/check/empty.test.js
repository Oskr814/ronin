import assert from 'node:assert/strict';
import { test } from 'node:test';
import { receipt } from '../src/receipt.js';

test('un carrito vacío lo dice', () => {
  assert.equal(receipt({ lines: [] }), 'El carrito está vacío.');
});

test('uno con líneas sigue igual', () => {
  assert.equal(receipt({ lines: [{ name: 'Taza', price: 1000, quantity: 1 }] }).split('\n')[0], '1 x Taza: 10,00 €');
});
