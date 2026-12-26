import { getDb } from '@platform/db/db.js';
import { settleCards } from '@domains/chat/actions/store.js';
import { log } from '@platform/logger.js';
import { can } from '@domains/access/team.js';
import { sees } from '@domains/access/access.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { DomainError } from '@platform/errors.js';
import { decidableBig, devDecide, parseDevDecision, specGoingOn, takenDirect } from '@domains/portal/dev-decision.js';
import { getRequest, issueName } from '@domains/portal/requests.js';
import { requestWorkItem } from '@domains/portal/tracker.js';
import type { PortalRequest } from '@domains/portal/types.js';
import { itemActionFor, type Person } from '../items/service/acts.js';
import type { Wake } from '../items/types.js';
import { askSpec } from '../spec/ask.js';

// Deciding a request (#1467), from its page and from its chat: the same
// checks and the same result. A big one is done directly by delegating its
// issue, as that issue's own page does, with what was agreed; or its spec is
// asked for. The rest is the portal's (domains/portal/dev-decision.ts).

export type HowDecided = 'direct' | 'spec' | 'redirect' | 'decline';

export const NOT_WAITING = 'Este pedido ya no espera la decisión del equipo.';

const specOpen = (r: PortalRequest) => `El spec de este pedido ya se está conversando en ${issueName(r)}.`;

// A request the team has, for who sees its repo: never what's only a conversation of whoever asks.
export async function requestSeen(access: Access, n: number): Promise<PortalRequest | null> {
  const r = await getRequest(n);

  return r && !r.talk && !r.withdrawn && sees(access, r.repo) ? r : null;
}

// The dashboard's id of its issue, once it has one.
export async function issueItemOf(r: PortalRequest): Promise<string | null> {
  if (r.issue) return `${r.repo}#${r.issue.number}`;

  return r.work ? requestWorkItem(getDb(), r.work) : null;
}

export const waitsDecision = (r: PortalRequest) => r.status === 'awaiting-dev' || decidableBig(r);

// Its issue, delegated with what was agreed, or its spec asked for. `item`: where it goes on.
async function decideBig(person: Person, r: PortalRequest, how: 'direct' | 'spec', text: string, wake?: Wake): Promise<{ item: string }> {
  if (!decidableBig(r)) throw new DomainError(NOT_WAITING, { status: 409 });
  if (await specGoingOn(r)) throw new DomainError(specOpen(r), { status: 409 });
  const item = await issueItemOf(r);
  if (!item) throw new DomainError('El issue de este pedido ya no está.', { status: 409 });

  if (how === 'spec') {
    await askSpec(getDb(), { login: person.session.login, access: person.access }, { item, app: r.app, ...(text ? { text } : {}) });

    return { item };
  }

  await itemActionFor(person, item, { action: 'assign', ...(text ? { text } : {}) }, wake);
  await takenDirect(r.number, person.session.login);

  return { item };
}

// What was decided, and the item where it goes on, if there's one already.
export async function decideRequest(
  person: Person,
  n: number,
  asked: { how: HowDecided; text?: string },
  wake?: Wake,
): Promise<{ request: PortalRequest; item: string | null }> {
  const r = await requestSeen(person.access, n);
  if (!r) throw new DomainError('no existe ese pedido', { status: 404 });
  if (!can(person.access, r.repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });

  const { login } = person.session;
  const { how } = asked;
  const text = asked.text?.trim() ?? '';
  let item: string | null = null;
  if (how === 'spec' || (how === 'direct' && r.status === 'big')) ({ item } = await decideBig(person, r, how, text, wake));
  else {
    const decision = how === 'direct' ? 'review' : how;
    await devDecide(n, { ...parseDevDecision({ decision, reason: text, approach: text, note: text }), by: login });
  }

  // What ronin had proposed in its chat no longer waits.
  await settleCards(getDb(), r.repo, [`P-${n}`], 'request-propose', login).catch((error: unknown) =>
    log.error(`chat: no se pudo cerrar la propuesta del pedido P-${n}`, error),
  );

  return { request: (await getRequest(n))!, item };
}
