import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discount, subtotal, total } from '../src/cart.js';

const lines = [
  { name: 'Taza', price: 1250, quantity: 2 },
  { name: 'Plato', price: 800, quantity: 1 },
];

test('suma las líneas', () => {
  assert.equal(subtotal({ lines }), 3300);
});

test('aplica el porcentaje del cupón', () => {
  assert.equal(discount({ lines, coupon: 'BIENVENIDA' }), 330);
  assert.equal(total({ lines, coupon: 'BIENVENIDA' }), 3465);
});

test('un cupón que no existe no descuenta', () => {
  assert.equal(total({ lines, coupon: 'OTRO' }), 3795);
});
