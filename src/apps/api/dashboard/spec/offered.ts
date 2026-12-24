import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { openConversation } from '@domains/chat/store.js';
import type { SpecOffered } from '@domains/spec/types.js';
import { isReadAction } from '@apps/api/dashboard/chat/actions/reads.js';
import { itemOffered } from '@apps/api/dashboard/chat/offered.js';
import { itemViewed, type Viewer } from '@apps/api/dashboard/chat/viewed.js';

// What the spec's session may ask for on behalf of who writes in it
// (#1086): Aprobar el spec, when the page offers it to that person, as the
// chat reads it (chat/offered.ts), and reading another issue, pull request
// or repository (#1146), with what that person sees. With the issue's
// conversation, where what it asks for is kept.

const isSpecAction = (action: string) => action === 'approve-spec' || isReadAction(action);

export async function specOffered(db: Db, who: Viewer, item: string): Promise<SpecOffered | null> {
  try {
    const what = await itemViewed(who, db, item);
    if (!what?.entry) return null;

    const items = [...new Set([what.place.item, ...what.place.related, ...(what.conversation?.items ?? [])])];
    const actions = (await itemOffered(who, items)).filter((o) => isSpecAction(o.action));
    if (!actions.length) return null;

    const conversation = what.conversation ?? (await openConversation(db, what.entry.productRepo, what.place));

    return { conversation: conversation.id, actions };
  } catch (error) {
    // Unread, ronin asks for nothing this turn: the message goes anyway.
    log.error(`spec: no se pudo leer qué ofrece la página en ${item}`, error);

    return null;
  }
}
