import { can } from '@domains/access/team.js';
import { currentPart, isClosed, partName } from '@domains/chat/parts.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { getDb } from '@platform/db/db.js';
import { send } from '../send.js';
import { PART_CHANGE } from '../thread.js';
import { itemViewed } from '../viewed.js';
import { GONE, NO_PERMISSION } from './check.js';

// A change asked from a part that already merged, or from the spec (#1209):
// ronin proposes to do it in the part in progress, and once confirmed it's
// the person's message there, in Cambiar, as if they had written it on its page.

export const isPartChange = (row: Pick<ChatAction, 'action'>) => row.action === PART_CHANGE;

const NO_PART = 'Ya no hay una parte en curso con una rama donde hacerlo.';

type Found = { ok: true; item: string; number: number } | { ok: false; why: string };

async function find(row: ChatAction, person: Person): Promise<Found> {
  if (!can(person.access, row.repo, 'acciones')) return { ok: false, why: NO_PERMISSION };

  const what = await itemViewed({ access: person.access, login: person.session.login }, getDb(), row.item);
  if (!what?.thread || what.entry?.productRepo !== row.repo) return { ok: false, why: GONE };

  const { spec, here } = what.thread;
  const part = currentPart(spec);
  if (!isClosed(here) || !part?.open || part.page === null || part.position === null) return { ok: false, why: NO_PART };

  return { ok: true, item: part.page, number: part.position };
}

const textOf = (row: ChatAction) => (typeof row.input.text === 'string' ? row.input.text : '');

export async function partChangeCard(row: ChatAction, person: Person): Promise<{ card: ChatActionCard } | { why: string }> {
  const found = await find(row, person);
  if (!found.ok) return { why: found.why };

  const why = typeof row.input.why === 'string' ? row.input.why : '';

  return {
    card: {
      title: `Cambio en la ${partName({ position: found.number }).toLowerCase()}`,
      button: `Hacerlo en la parte ${found.number}`,
      text: { label: 'Qué cambiar', value: textOf(row) },
      notes: why ? [why] : [],
      item: { id: found.item, title: `Parte ${found.number}` },
    },
  };
}

// Confirmed: the same message however many times it's tried. The part on the
// card, or none: another one in progress by now isn't what they confirmed.
export async function runPartChange(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await find(row, person);
  if (!found.ok) return { why: found.why };
  if (row.card?.item?.id !== found.item) return { why: 'La parte en curso cambió desde que se propuso: no se hizo nada.' };

  const sent = await send({ access: person.access, login: person.session.login }, null, {
    fields: { clientId: `card-${row.id}`, text: textOf(row), mode: 'change', refs: '[]', item: found.item },
    files: [],
  });

  return { result: { part: found.number, message: `${sent.conversation}:${sent.n}` } };
}
