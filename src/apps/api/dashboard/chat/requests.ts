import { isRequestItem } from '@platform/actions/catalog/chat.js';
import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { findConversation } from '@domains/chat/store.js';
import type { ChatOffer } from '@domains/chat/types.js';
import { TEAM_HELD } from '@domains/portal/requests.js';
import { issueItemOf, requestSeen, waitsDecision } from '../requests/decide.js';
import type { ChatPlace } from './place.js';
import type { Viewed } from './view.js';
import { itemViewed, type Viewer } from './viewed.js';

// The chat of a request's page (#1467), by its number (P-12): the team's,
// which whoever asked doesn't see. Once it has an issue, it's that issue's
// conversation, so what was agreed goes on there.

export const requestNumber = (item: string) => Number(item.slice(2));

export async function requestViewed(who: Viewer, db: Db, id: string): Promise<(Viewed & { place: ChatPlace }) | null> {
  const r = await requestSeen(who.access, requestNumber(id));
  if (!r) return null;

  const issue = await issueItemOf(r);
  const base = issue ? await itemViewed(who, db, issue) : null;
  const entry = base?.entry ?? (await visibleRepos(who.access)).find((e) => e.productRepo === r.repo) ?? null;
  const place: ChatPlace = {
    branch: base?.place.branch ?? null,
    ...(base?.place.fork ? { fork: true as const } : {}),
    item: id,
    kind: 'request',
    related: base ? [base.place.item, ...base.place.related] : [],
  };
  const conversation = await findConversation(db, place);

  return { kind: 'item', branch: null, change: false, ...base, entry, conversation, place, items: [id, ...place.related] };
}

// What may be asked of the requests of a conversation: deciding them while
// they wait for it, and writing to whoever asked while the team has them.
export async function requestsOffered(who: Viewer, items: string[]): Promise<ChatOffer[]> {
  const offered: ChatOffer[] = [];
  for (const item of items.filter(isRequestItem)) {
    const r = await requestSeen(who.access, requestNumber(item));
    if (!r || !can(who.access, r.repo, 'acciones')) continue;

    if (waitsDecision(r)) offered.push({ action: 'request-propose', item }, { action: 'request-decide', item });
    if (TEAM_HELD.includes(r.status)) offered.push({ action: 'request-message', item });
  }

  return offered;
}
