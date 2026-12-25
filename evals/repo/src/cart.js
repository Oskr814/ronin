import { findCoupon } from './coupons.js';
import { percentOf } from './money.js';

// Un carrito: { lines: [{ name, price, quantity }], coupon?: 'CODIGO' }

export function subtotal(cart) {
  return cart.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
}

export function discount(cart) {
  const coupon = cart.coupon ? findCoupon(cart.coupon) : null;

  return coupon ? percentOf(subtotal(cart), coupon.percent) : 0;
}

export function total(cart) {
  return subtotal(cart) - discount(cart);
}
