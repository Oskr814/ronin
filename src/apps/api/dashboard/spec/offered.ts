import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { openConversation } from '@domains/chat/store.js';
import type { SpecOffered } from '@domains/spec/types.js';
import { itemOffered } from '@apps/api/dashboard/chat/offered.js';
import { itemViewed, type Viewer } from '@apps/api/dashboard/chat/viewed.js';

// What the spec's session may ask for on behalf of who writes in it
// (#1086): Aprobar el spec and Detener, when the page offers them to that
// person, as the chat reads it (chat/offered.ts). With the issue's
// conversation, where the card goes: opened only when there's one to leave.

const SPEC_ACTIONS = new Set(['approve-spec', 'spec-stop']);

export async function specOffered(db: Db, who: Viewer, item: string): Promise<SpecOffered | null> {
  try {
    const what = await itemViewed(who, db, item);
    if (!what?.entry) return null;

    const items = [...new Set([what.place.item, ...what.place.related, ...(what.conversation?.items ?? [])])];
    const actions = (await itemOffered(who, items)).filter((o) => SPEC_ACTIONS.has(o.action));
    if (!actions.length) return null;

    const conversation = what.conversation ?? (await openConversation(db, what.entry.productRepo, what.place));

    return { conversation: conversation.id, actions };
  } catch (error) {
    // Unread, ronin asks for nothing this turn: the message goes anyway.
    log.error(`spec: no se pudo leer qué ofrece la página en ${item}`, error);

    return null;
  }
}
