import type { filesContext } from '../service.js';
import { refNumbers } from '../detail.js';
import type { ItemRef } from '../types.js';

// What the item routes share: their refusals, the size of a body, and what a
// write expires.

export const NO_ITEM = { error: 'ese ítem no es un issue ni un pull request de un repositorio del tablero' };
export const NO_PR = { error: 'ese ítem no tiene un pull request de un repositorio del tablero' };
export const NO_EXPLORATION = { error: 'ese ítem no es un pull request de exploración abierto de un repositorio del tablero' };
export const MAX_BODY = 16 * 1024;

// A change only as JSON: a form from another site can't send it, on top of
// tailnet.ts's Origin check.

// After a write (#368), what it changed is read again right away
// (freshness.ts, expireItem). Only the item's numbers: the other items of the
// repo stay.
export const numbersOf = (ref: ItemRef) => refNumbers(ref);

export type FilesCtx = NonNullable<Awaited<ReturnType<typeof filesContext>>>;
