import { itemById } from './items.js';
import { S } from './store.js';

// Whose chat the right column shows: the open item's, a person's request's
// by its number (#1467), or none, the workspace's.

const REQUEST = /^P-(\d+)$/;

export const requestItem = (n: number): string => `P-${n}`;

export function requestOf(item: string | null): number | null {
  const match = REQUEST.exec(item ?? '');

  return match ? Number(match[1]) : null;
}

export function chatItem(): string | null {
  const item = itemById(S.sel)?.id;
  if (item) return item;

  return S.page === 'pedido' && S.ped.n ? requestItem(Number(S.ped.n)) : null;
}
