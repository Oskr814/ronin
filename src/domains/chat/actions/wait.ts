import type { Db } from '@platform/db/db.js';
import { getChatAction, moveChatAction, type ChatAction } from './store.js';

// How long the session waits for the API to take what it asked (#1081,
// 3.5). Past it, `asking` goes `failed`: being a conditional step, the API
// can't take it late. Once `running`, it waits for the end.
export const TAKE_TIMEOUT_MS = 30_000;
const RUN_TIMEOUT_MS = 5 * 60_000;
const POLL_MS = 250;

export const NOT_TAKEN = 'ronin no respondió a tiempo: no se hizo nada.';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Until the API answers: what it came to, never `asking` nor `running`, but
// for one still running after RUN_TIMEOUT_MS, as it is.
export async function waitChatAction(db: Db, id: string, opts: { takeMs?: number; runMs?: number; pollMs?: number } = {}): Promise<ChatAction> {
  const takeMs = opts.takeMs ?? TAKE_TIMEOUT_MS;
  const runMs = opts.runMs ?? RUN_TIMEOUT_MS;
  const started = Date.now();

  for (;;) {
    const now = await getChatAction(db, id);
    if (!now) throw new Error(`chat: no existe la acción ${id}`);
    if (now.status !== 'asking' && now.status !== 'running') return now;

    const waited = Date.now() - started;
    if (now.status === 'asking' && waited >= takeMs) {
      const failed = await moveChatAction(db, id, ['asking'], 'failed', { error: NOT_TAKEN });
      // Taken meanwhile: it goes on waiting for it.
      if (failed) return failed;
    }
    if (now.status === 'running' && waited >= takeMs + runMs) return now;

    await sleep(opts.pollMs ?? POLL_MS);
  }
}
