import { discount, subtotal, total } from './cart.js';
import { format } from './money.js';

export function receipt(cart) {
  if (cart.lines.length === 0) return 'El carrito está vacío.';

  const rows = cart.lines.map((line) => `${line.quantity} x ${line.name}: ${format(line.price * line.quantity)}`);
  const off = discount(cart);

  rows.push(`Subtotal: ${format(subtotal(cart))}`);
  if (off > 0) rows.push(`Descuento: -${format(off)}`);
  rows.push(`Total: ${format(total(cart))}`);

  return rows.join('\n');
}
