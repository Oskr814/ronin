import type { Finding } from './model.js';

// An invented finding for the tests (#1149): a coupon that can leave a cart's total below zero.
export const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'f1',
  repo: 'northwind/shoppingcart',
  pr: 7,
  path: 'src/cart/coupon.ts',
  side: 'new',
  lineFrom: 3,
  lineTo: 3,
  snippet: 'total - discount',
  lineText: '  return total - discount;',
  kind: 'bug',
  title: 'Puede quedar negativo',
  text: 'Un cupón mayor que el total deja el pedido en negativo.',
  status: 'open',
  origin: 'reading',
  foundSha: 'a'.repeat(40),
  seenSha: 'a'.repeat(40),
  fixedSha: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: '2026-12-19T10:00:00Z',
  updatedAt: '2026-12-19T10:00:00Z',
  talked: false,
  ...over,
});
