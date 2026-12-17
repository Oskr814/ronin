import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { LiveText } from '@platform/agents/conversation/live-text.js';
import { updateMessage, type SpecSession } from './store.js';

// A spec's answer as it's written (#931): on the bus as SPEC_TEXT_EVENT, and in its message.

export { shownText } from '@platform/agents/conversation/live-text.js';

export const SPEC_TEXT_EVENT = 'spec-text';

export function specLiveText(db: Db, session: Pick<SpecSession, 'id' | 'repo' | 'issue'>): LiveText {
  return new LiveText({
    publish: (piece) => publishQuietly(db, { type: SPEC_TEXT_EVENT, repo: session.repo, issue: session.issue, session: session.id, ...piece }),
    save: (n, text) => updateMessage(db, session, n, { text }),
  });
}
