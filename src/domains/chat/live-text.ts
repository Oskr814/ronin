import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { LiveText } from '@platform/agents/conversation/live-text.js';
import { CHAT_TEXT_EVENT } from './constants.js';
import { audienceOf, updateMessage } from './store.js';
import type { Conversation } from './types.js';

// The chat's answer as it's written (#1079): on the bus as CHAT_TEXT_EVENT,
// to who can see the conversation, and in its message.
export function chatLiveText(db: Db, conversation: Conversation): LiveText {
  return new LiveText({
    publish: (piece) => publishQuietly(db, { type: CHAT_TEXT_EVENT, conversation: conversation.id, ...audienceOf(conversation), ...piece }),
    save: (n, text) => updateMessage(db, conversation, n, { text }),
  });
}
