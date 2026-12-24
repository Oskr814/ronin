import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCart } from '../src/import.js';
import { receipt } from '../src/receipt.js';

test('el recibo de un carrito importado muestra el precio del archivo', () => {
  assert.match(receipt(parseCart('Lámpara;19,99;1')), /Total: 19,99 €/);
});

test('cada precio con dos decimales se lee exacto', () => {
  for (let cents = 0; cents <= 20_000; cents++) {
    const text = `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;

    assert.equal(parseCart(`Algo;${text};1`).lines[0].price, cents, text);
  }
});

test('un carrito que no viene de un archivo da lo mismo que antes', () => {
  assert.match(receipt({ lines: [{ name: 'Taza', price: 1998, quantity: 1 }] }), /Total: 19,98 €/);
});
