import { findCoupon } from './coupons.js';
import { percentOf } from './money.js';

const SHIPPING = 495;
const FREE_FROM = 5000;

// Un carrito: { lines: [{ name, price, quantity }], coupon?: 'CODIGO' }

export function subtotal(cart) {
  return cart.lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
}

export function discount(cart) {
  const coupon = cart.coupon ? findCoupon(cart.coupon) : null;

  return coupon ? percentOf(subtotal(cart), coupon.percent) : 0;
}

export function shipping(cart) {
  if (cart.lines.length === 0) return 0;

  return subtotal(cart) - discount(cart) >= FREE_FROM ? 0 : SHIPPING;
}

export function total(cart) {
  return subtotal(cart) - discount(cart) + shipping(cart);
}
