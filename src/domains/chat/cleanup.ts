import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import { removeClone, whileCloneMoves } from './checkout.js';
import { conversationOfClone, conversationOfHome, filesDirFor } from './paths.js';
import { forgetFiles, getConversation, lastUseOf } from './store.js';

// What the chat leaves behind (#1079), taken by the tick. The messages stay
// for good; the attachments and each session's home, KEEP_MS since the
// conversation was last used; a conversation's own clone, CLONE_MS since a
// session last read it: the next message makes it again, in the same place.

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 90 * DAY_MS;
const CLONE_MS = DAY_MS;

const names = (dir: string) => readdir(dir).catch(() => [] as string[]);

// In the active repo: the clones and the homes of its conversations.
export async function sweepChatDirs(db: Db, now = Date.now()): Promise<void> {
  const base = activeRepo().worktreeBasePath;
  for (const name of await names(base)) {
    const clone = conversationOfClone(name);
    const id = clone ?? conversationOfHome(name);
    if (id === null) continue;

    const use = await lastUseOf(db, id);
    if (use && (use.live || now - use.at.getTime() <= (clone !== null ? CLONE_MS : KEEP_MS))) continue;

    if (clone !== null) await whileCloneMoves(id, 'skip', () => removeClone(join(base, name)));
    else await host().fs.rm(join(base, name), { recursive: true, force: true });
  }
}

// Every conversation's attachments: the ones past their time, and those of a
// conversation that's gone. Returns how many conversations lost theirs.
export async function sweepChatFiles(db: Db, now = Date.now()): Promise<number> {
  let swept = 0;
  for (const id of await names(config.chatAttachmentsDir)) {
    const conversation = await getConversation(db, id);
    if (conversation) {
      // A file just kept, whose message is on its way, counts as a use.
      const kept = await stat(filesDirFor(id)).then(
        (s) => s.mtimeMs,
        () => 0,
      );
      if (now - Math.max(kept, Date.parse(conversation.activeAt)) <= KEEP_MS) continue;
    }

    await rm(filesDirFor(id), { recursive: true, force: true });
    if (conversation) await forgetFiles(db, id);
    swept++;
  }

  return swept;
}
