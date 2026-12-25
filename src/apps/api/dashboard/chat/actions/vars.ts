import { withActiveRepo } from '@platform/agents/repo-context.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { listPreviewVars } from '@domains/runtime/preview-vars.js';
import { reservedVar } from '@domains/runtime/app.js';
import { itemContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';

// ronin asks for the variables a preview lacks (#1162): by name, on a card
// with a masked field for each. The person's browser gives the values to
// the preview's own route (items/routes/preview-vars.ts) and then confirms
// the card, which never has them: nor does the agent, nor this row.

export const PREVIEW_VARS = 'preview-vars';

export const isVars = (row: Pick<ChatAction, 'action'>) => row.action === PREVIEW_VARS;

export const SENSITIVE =
  'No conviene poner valores de producción ni secretos que se usen en otro lado: el código de la rama los puede leer. Si se usa uno, hay que rotarlo después.';

export const NOT_GIVEN = 'Todavía no hay ningún valor guardado para esas variables.';

type Found = { ok: true; repo: NonNullable<Awaited<ReturnType<typeof itemContext>>>['entry']; pr: number; names: string[] } | { ok: false; why: string };

async function find(row: ChatAction, person: Person): Promise<Found> {
  if (!can(person.access, row.repo, 'acciones')) return { ok: false, why: NO_PERMISSION };

  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { ok: false, why: GONE };
  if (ctx.detail.pr?.state !== 'OPEN') return { ok: false, why: 'Esta página no tiene un pull request abierto.' };

  const names = Array.isArray(row.input.names) ? row.input.names.filter((n): n is string => typeof n === 'string') : [];
  const ours = names.filter(reservedVar);
  if (ours.length) return { ok: false, why: `${ours.join(', ')}: es de la instalación, no se puede cambiar.` };

  return { ok: true, repo: ctx.entry, pr: ctx.detail.pr.number, names: [...new Set(names)] };
}

export async function varsCard(row: ChatAction, person: Person): Promise<{ card: ChatActionCard } | { why: string }> {
  const found = await find(row, person);
  if (!found.ok) return { why: found.why };

  return {
    card: {
      title: 'Variables de entorno de la preview',
      button: 'Guardar',
      fields: found.names,
      notes: ['Los valores van directo a la preview: no pasan por el chat ni se vuelven a mostrar, y se borran al bajarla.', SENSITIVE],
    },
  };
}

// Confirmed: at least one of them was given since the card was left.
export async function varsGiven(row: ChatAction, person: Person): Promise<{ given: string[] } | { why: string }> {
  const found = await find(row, person);
  if (!found.ok) return { why: found.why };

  const saved = await withActiveRepo(found.repo, () => listPreviewVars(found.pr));
  const given = saved.filter((v) => found.names.includes(v.name) && Date.parse(v.at) >= Date.parse(row.createdAt)).map((v) => v.name);

  return given.length ? { given } : { why: NOT_GIVEN };
}
