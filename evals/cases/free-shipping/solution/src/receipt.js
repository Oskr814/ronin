import { discount, shipping, subtotal, total } from './cart.js';
import { format } from './money.js';

export function receipt(cart) {
  const rows = cart.lines.map((line) => `${line.quantity} x ${line.name}: ${format(line.price * line.quantity)}`);
  const off = discount(cart);
  const sent = shipping(cart);

  rows.push(`Subtotal: ${format(subtotal(cart))}`);
  if (off > 0) rows.push(`Descuento: -${format(off)}`);
  if (cart.lines.length > 0) rows.push(`Envío: ${sent > 0 ? format(sent) : 'gratis'}`);
  rows.push(`Total: ${format(total(cart))}`);

  return rows.join('\n');
}
