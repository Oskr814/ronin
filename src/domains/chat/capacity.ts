import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { sameProcess } from '@platform/workers/process.js';
import { CHAT_CONTROL } from './constants.js';
import { FULL_TEXT, waitInLine } from './lines.js';
import { changed, hasQueued, openSessions, pidSet } from './store.js';
import type { ChatControl, Conversation } from './types.js';

// How many sessions of the chat are up at once in the installation (#1079):
// each is a process of the agent that stays up between messages, and the
// server's memory says how many fit (chat.maxLive).

interface PlaceOptions {
  pid: number;
  max: number;
  alive?: (pid: number | null, mark: string | null) => boolean;
}

type Place = { taken: true } | { taken: false; quiet: { conversationId: string; login: string } | null };

// A place for the session, which is open from then on, with its pid. At the
// limit, none, and the quietest one without anything to answer, which can
// make room. One at a time, so two sessions never take the last place.
export async function takePlace(db: Db, conversation: Conversation, login: string, opts: PlaceOptions): Promise<Place> {
  const alive = opts.alive ?? sameProcess;

  const place = await db.transaction().execute(async (trx): Promise<Place> => {
    await sql`select pg_advisory_xact_lock(hashtext('ronin:chat:places'))`.execute(trx);
    const others = (await openSessions(trx)).filter((s) => alive(s.pid, s.pidMark) && !(s.conversationId === conversation.id && s.login === login));
    if (others.length >= opts.max) {
      const quiet = others.find((s) => !s.answering);

      return { taken: false, quiet: quiet ? { conversationId: quiet.conversationId, login: quiet.login } : null };
    }

    await trx
      .updateTable('conversation_sessions')
      .set({ status: 'open', ...pidSet(opts.pid), error: null })
      .where('conversation_id', '=', conversation.id)
      .where('login', '=', login)
      .execute();

    return { taken: true };
  });
  if (place.taken) changed(db, conversation);

  return place;
}

const AGAIN_MS = 2_000;
// A quiet session gives its place in a moment: only a longer wait is said.
const SAY_AFTER_MS = 6_000;

// Waits for a place, asking the quietest session to pause. False when there's
// nothing left to answer (the person stopped it while it waited).
export async function waitPlace(
  db: Db,
  conversation: Conversation,
  login: string,
  opts: PlaceOptions & { againMs?: number; sayAfterMs?: number },
): Promise<boolean> {
  for (const since = Date.now(); ; await sleep(opts.againMs ?? AGAIN_MS)) {
    if (!(await hasQueued(db, conversation.id, login))) return false;
    const place = await takePlace(db, conversation, login, opts);
    if (place.taken) return true;

    if (place.quiet) {
      const control: ChatControl = { conversation: place.quiet.conversationId, login: place.quiet.login, pause: true };
      publishQuietly(db, { type: CHAT_CONTROL, ...control });
    }
    if (Date.now() - since >= (opts.sayAfterMs ?? SAY_AFTER_MS)) await waitInLine(db, conversation, login, FULL_TEXT);
  }
}
