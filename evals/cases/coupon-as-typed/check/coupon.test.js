import assert from 'node:assert/strict';
import { test } from 'node:test';
import { total } from '../src/cart.js';

const lines = [{ name: 'Taza', price: 1000, quantity: 1 }];

test('vale igual como se escriba', () => {
  for (const coupon of ['BIENVENIDA', 'bienvenida', 'Bienvenida', ' BIENVENIDA ', 'bienvenida \n'])
    assert.equal(total({ lines, coupon }), 900, JSON.stringify(coupon));
});

test('uno que no existe sigue sin descontar', () => {
  for (const coupon of ['OTRO', '', '   ', 'BIEN VENIDA']) assert.equal(total({ lines, coupon }), 1000, JSON.stringify(coupon));
});
