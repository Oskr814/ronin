import { getDb, type Db } from '@platform/db/db.js';
import { sees } from '@domains/access/access.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { findConversation, getConversation } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import { itemRef } from '@apps/api/dashboard/items/service.js';
import { isRequestItem } from '@platform/actions/catalog/chat.js';
import { placeOf, type ChatPlace } from './place.js';
import { requestViewed } from './requests.js';
import { threadPlace } from './thread.js';
import type { Viewed } from './view.js';

// Which conversation somebody asks for (#1079), and whether it's there for
// them: an item's, for who sees its repo; a person's own, for nobody else.

export interface Viewer {
  access: Access;
  login: string;
}

// The conversation, when whoever asks may see it.
export async function seen(who: Viewer, id: string): Promise<{ db: Db; conversation: Conversation } | null> {
  const db = getDb();
  const conversation = await getConversation(db, id);

  return conversation && readable(who, conversation) ? { db, conversation } : null;
}

// Its own person, while they still see the repo it's about; an item's, who sees its repo.
function readable({ access, login }: Viewer, conversation: Conversation): boolean {
  if (conversation.owner !== null && conversation.owner !== login) return false;

  return conversation.repo === null || sees(access, conversation.repo);
}

const inPlace = (place: ChatPlace): Pick<Viewed, 'branch' | 'change' | 'fork'> => ({
  branch: place.branch,
  change: place.kind === 'change',
  fork: place.fork ?? false,
});

// An item's, with its place: where its conversation is opened the first time somebody writes.
export async function itemViewed(who: Viewer, db: Db, id: string): Promise<(Viewed & { place: ChatPlace }) | null> {
  if (isRequestItem(id)) return requestViewed(who, db, id);
  const found = await itemRef(who.access, id);
  if (!found) return null;

  const alone = placeOf(found.entry.productRepo, found.ref, found.gh);
  // Of a spec with parts (#1209): the part says which items share its conversation, also once it's done.
  const thread = await threadPlace(db, found.entry.productRepo, [alone.item, ...alone.related]);
  const place = thread ? { ...alone, related: thread.here.items.filter((i) => i !== alone.item) } : alone;
  const conversation = await findConversation(db, place);
  if (conversation && !readable(who, conversation)) return null;

  return { conversation, kind: 'item', entry: found.entry, place, items: [place.item, ...place.related], thread, ...inPlace(place) };
}

// A conversation by its id: an item's, as its item shows it.
export async function viewed(access: Access, conversation: Conversation): Promise<Viewed> {
  const entries = await visibleRepos(access);
  const entry = entries.find((e) => e.productRepo === conversation.repo) ?? (conversation.repo === null ? entries[0] : undefined) ?? null;
  let shown: Viewed = { conversation, kind: conversation.kind, entry, branch: null, change: false };

  // The half with an open branch says which.
  for (const item of conversation.items.filter((i) => !isRequestItem(i))) {
    const found = await itemRef(access, item);
    if (!found) continue;
    shown = { ...shown, ...inPlace(placeOf(found.entry.productRepo, found.ref, found.gh)) };
    if (shown.branch !== null) return shown;
  }

  return shown;
}

// The open branch a conversation's item has, for the tick, which sees every repo.
export async function branchOfConversation(conversation: Conversation): Promise<string | null> {
  if (conversation.repo === null || !conversation.items.length) return null;

  return (await viewed({ admin: true, repos: [{ repo: conversation.repo, role: 'admin' }] }, conversation)).branch;
}
