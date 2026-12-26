import { DomainError } from '@platform/errors.js';
import { getUser } from '@domains/access/accounts.js';
import { can } from '@domains/access/team.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { issueName, TEAM_HELD } from '@domains/portal/requests.js';
import { writeToPerson } from '@domains/portal/team-conversation.js';
import type { PortalRequest } from '@domains/portal/types.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { decideRequest, NOT_WAITING, requestSeen, waitsDecision, type HowDecided } from '@apps/api/dashboard/requests/decide.js';
import { requestNumber } from '../requests.js';
import { NO_PERMISSION } from './check.js';

// What the chat of a request asks for (#1467): how to do it, on a card the
// person answers with one of its two buttons; deciding it, at once; and
// writing to whoever asked, which leaves the team and so waits for a click,
// unless the person said to send it.

const PROPOSE = 'request-propose';
const MESSAGE = 'request-message';
const ACTIONS = new Set([PROPOSE, 'request-decide', MESSAGE]);

export const isRequestAct = (row: Pick<ChatAction, 'action'>) => ACTIONS.has(row.action);

// tone: keep, an answer to the agent.
const ONLY_BIG = 'Solo un pedido grande tiene un spec: este se aprueba, se rehace con otro enfoque o no se hace.';

// tone: keep, an answer to the agent.
const ONLY_SMALL = 'Un pedido grande no tiene una propuesta que rehacer.';

const NOT_THERE = 'Ese pedido ya no está, o ya no lo ves.';

const textOf = (row: ChatAction) => (typeof row.input.text === 'string' ? row.input.text : '');

const howOf = (row: ChatAction) => row.input.how as HowDecided;

const LABEL = { direct: 'Hacerlo directo', spec: 'Pedir un spec' } as const;

const DECIDED: Record<HowDecided, { title: string; label: string }> = {
  direct: { title: 'Hacerlo directo', label: 'Lo acordado' },
  spec: { title: 'Pedir un spec', label: 'Con qué empieza' },
  redirect: { title: 'Hacerlo de otra forma', label: 'Cómo hacerlo' },
  decline: { title: 'No hacerlo', label: 'Motivo' },
};

async function nameOf(r: PortalRequest): Promise<string> {
  return (await getUser(r.userId))?.name.split(' ')[0] || 'la persona';
}

type Found = { r: PortalRequest } | { why: string };

async function find(row: ChatAction, person: Person): Promise<Found> {
  const r = await requestSeen(person.access, requestNumber(row.item));
  if (!r || r.repo !== row.repo) return { why: NOT_THERE };
  if (!can(person.access, r.repo, 'acciones')) return { why: NO_PERMISSION };
  if (row.action === MESSAGE) return TEAM_HELD.includes(r.status) ? { r } : { why: 'Este pedido ya no está en manos del equipo.' };
  if (!waitsDecision(r)) return { why: NOT_WAITING };
  if (howOf(row) === 'spec' && r.status !== 'big') return { why: ONLY_BIG };
  if (howOf(row) === 'redirect' && r.status === 'big') return { why: ONLY_SMALL };

  return { r };
}

// Its card, and whether it waits for a click.
export async function requestCard(row: ChatAction, person: Person): Promise<{ card: ChatActionCard; waits: boolean } | { why: string }> {
  const found = await find(row, person);
  if ('why' in found) return found;

  const { r } = found;
  const value = textOf(row);
  if (row.action === MESSAGE) {
    const who = await nameOf(r);

    return {
      card: {
        title: `Mensaje para ${who}`,
        button: `Enviar a ${who}`,
        text: { label: '', value },
        notes: ['Le llega en su pedido y por correo, firmado «Equipo de desarrollo».'],
      },
      waits: row.input.now !== true,
    };
  }

  const how = howOf(row);
  if (row.action === PROPOSE) {
    const direct = how === 'direct';
    const other = direct ? 'spec' : 'direct';

    return {
      card: {
        title: direct ? 'Lo que se haría' : 'Con qué empezaría el spec',
        button: r.status === 'big' ? LABEL[how as 'direct' | 'spec'] : 'Aprobar con revisión',
        text: { label: '', value },
        notes: [],
        ...(r.status === 'big' ? { other: { label: LABEL[other], input: { how: other } } } : {}),
      },
      waits: true,
    };
  }
  const { title, label } = DECIDED[how];

  return { card: { title: `${title}: P-${r.number}`, button: title, ...(value ? { text: { label, value } } : {}), notes: [] }, waits: false };
}

// What the card says once it's done.
async function saidOf(how: HowDecided, r: PortalRequest): Promise<string> {
  const who = await nameOf(r);
  if (how === 'decline') return `El pedido se cerró. ${who} recibe el motivo.`;
  if (how === 'redirect') return `La propuesta se rehace con ese enfoque. ${who} la ve antes de que se vuelva a decidir.`;
  if (how === 'spec') return `El spec empezó en ${issueName(r)}, con lo que ya se habló aquí.`;
  if (r.status === 'big') return `Lo acordado quedó en ${issueName(r)} y ya se está trabajando. ${who} ve su pedido «En desarrollo».`;

  return `Aprobado: se abre su issue con lo acordado. ${who} ve su pedido «En desarrollo».`;
}

export async function runRequestAct(row: ChatAction, person: Person, wake?: Wake): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await find(row, person);
  if ('why' in found) return found;

  if (row.action === MESSAGE) {
    await writeToPerson(found.r.number, { text: textOf(row), images: [], by: person.session.login });

    return { result: { said: `Enviado. Cuando ${await nameOf(found.r)} responda, aparece aquí.` } };
  }

  const how = howOf(row);
  const { request, item } = await decideRequest(person, found.r.number, { how, text: textOf(row) }, wake);
  const ref = issueName(request);

  return { result: { said: await saidOf(how, request), ...(item && ref ? { created: [{ id: item, ref, title: request.title }] } : {}) } };
}

// As an action done at once runs it: why it couldn't, thrown.
export async function requestDone(row: ChatAction, person: Person, wake?: Wake): Promise<Record<string, unknown>> {
  const done = await runRequestAct(row, person, wake);
  if ('why' in done) throw new DomainError(done.why, { status: 409 });

  return done.result;
}
