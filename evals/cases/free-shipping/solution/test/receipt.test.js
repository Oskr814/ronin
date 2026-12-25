import assert from 'node:assert/strict';
import { test } from 'node:test';
import { receipt } from '../src/receipt.js';

test('escribe las líneas, el descuento y el total', () => {
  const cart = { lines: [{ name: 'Taza', price: 1250, quantity: 2 }], coupon: 'BIENVENIDA' };

  assert.equal(receipt(cart), ['2 x Taza: 25,00 €', 'Subtotal: 25,00 €', 'Descuento: -2,50 €', 'Envío: 4,95 €', 'Total: 27,45 €'].join('\n'));
});
