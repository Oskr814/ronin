import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shipping, total } from '../src/cart.js';
import { receipt } from '../src/receipt.js';

const cart = (price, coupon) => ({ lines: [{ name: 'Taza', price, quantity: 1 }], ...(coupon ? { coupon } : {}) });

test('cobra el envío por debajo de 50 €', () => {
  assert.equal(shipping(cart(4999)), 495);
  assert.equal(total(cart(4999)), 5494);
});

test('es gratis desde 50 € justos', () => {
  assert.equal(shipping(cart(5000)), 0);
  assert.equal(total(cart(5000)), 5000);
});

test('cuenta lo que se paga, ya con el descuento', () => {
  assert.equal(shipping(cart(5500, 'BIENVENIDA')), 495);
  assert.equal(total(cart(5500, 'BIENVENIDA')), 5445);
  assert.equal(shipping(cart(5556, 'BIENVENIDA')), 0);
});

test('un carrito sin productos no paga envío', () => {
  assert.equal(shipping({ lines: [] }), 0);
  assert.equal(total({ lines: [] }), 0);
  assert.doesNotMatch(receipt({ lines: [] }), /Envío/);
});

test('el recibo lo dice justo antes del total', () => {
  assert.deepEqual(receipt(cart(1000)).split('\n').slice(-2), ['Envío: 4,95 €', 'Total: 14,95 €']);
  assert.deepEqual(receipt(cart(6000)).split('\n').slice(-2), ['Envío: gratis', 'Total: 60,00 €']);
});
