import type { Db } from '@platform/db/db.js';
import { saidIn, saidSince, type Said } from '@domains/chat/said.js';
import { saidInSpec, saidToPrototypes } from '@domains/chat/spec.js';
import { findConversation } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import type { SpecSession } from './types.js';

// The issue's conversation is one: the chat's messages, the spec's and the
// changes asked live to its prototypes. The agents of the spec's process
// read here what was said where they weren't.

type Place = Pick<SpecSession, 'id' | 'repo' | 'item' | 'prNumber'>;

// The chat's half: none until someone writes in the issue's chat.
export function conversationOf(db: Db, session: Place): Promise<Conversation | null> {
  return findConversation(db, { item: session.item, kind: 'issue', related: session.prNumber !== null ? [`${session.repo}#${session.prNumber}`] : [] });
}

async function saidInChat(db: Db, session: Place): Promise<Said[]> {
  const conversation = await conversationOf(db, session);

  return conversation ? saidIn(db, conversation) : [];
}

// For the spec's agent: what was said in the issue's chat, with what was asked for from a preview.
export async function chatTalk(db: Db, session: Place, since: string | null): Promise<string | null> {
  return saidSince(await saidInChat(db, session), since);
}

// For the prototypes' agent: all of it. The changes it made itself, only when
// its process is new (no `since`): the one that made them has them.
export async function wholeTalk(db: Db, session: Place, since: string | null): Promise<string | null> {
  const [chat, spec, asks] = await Promise.all([saidInChat(db, session), saidInSpec(db, session.id), since === null ? saidToPrototypes(db, session.id) : []]);

  return saidSince([...chat, ...spec, ...asks], since);
}
