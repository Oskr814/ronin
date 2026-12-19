import { getDb } from '@platform/db/db.js';
import type { EventHub, LiveEvent } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { askingSince, CHAT_ACTION_EVENT, failOrphans } from '@domains/chat/actions/store.js';
import { TAKE_TIMEOUT_MS } from '@domains/chat/actions/wait.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { noteAnalysis } from '../analysis-note.js';
import { isPreviewKind, notePreviewFailed } from '../preview-failed.js';
import { releaseHeld } from './held.js';
import { takeChatAction } from './take.js';

// The API takes what the sessions of the chat ask for (#1081, 3.5): on each
// notice of the bus, and, on starting or after it missed some, whatever is
// still `asking` from the last 30 s. One the API left `running` when it
// stopped is failed, not run again: it could repeat a comment.

export const ORPHAN = 'No se sabe si llegó a hacerse. Revisa la página.';

const quietly = (id: string, wake?: Wake) => void takeChatAction(id, { wake }).catch((error) => log.error(`chat: no se pudo tomar la acción ${id}`, error));

// A preview that failed says so in its item's conversation (#1082).
const failed = (id: string) => void notePreviewFailed(id).catch((error) => log.error(`chat: no se pudo avisar la preview que falló ${id}`, error));

// An analysis asked in the chat ended: ronin says how it went there (#1149).
const analyzed = (repo: string, pr: number) =>
  void noteAnalysis(repo, pr).catch((error) => log.error(`chat: no se pudo avisar el análisis de ${repo}#${pr}`, error));

// The answers that wait for a PR's changes (#1080): its changes moved.
const held = (repo: string | undefined, wake?: Wake) =>
  void releaseHeld(repo, { wake }).catch((error) => log.error('chat: no se pudieron revisar las respuestas en espera', error));

async function sweep(wake?: Wake): Promise<void> {
  for (const asked of await askingSince(getDb(), TAKE_TIMEOUT_MS)) quietly(asked.id, wake);
  held(undefined, wake);
}

export async function startChatActionListener(hub: EventHub | null, { wake }: { wake?: Wake } = {}): Promise<() => void> {
  const orphans = await failOrphans(getDb(), ORPHAN);
  if (orphans.length) log.info(`chat: ${orphans.length} acción(es) quedaron sin saber si se hicieron`);

  const stop =
    hub?.subscribe((event: LiveEvent) => {
      if (event.type === CHAT_ACTION_EVENT && event.status === 'asking' && typeof event.id === 'string') quietly(event.id, wake);
      if (event.type === 'pr-changes' && typeof event.repo === 'string') held(event.repo, wake);
      if (event.type === 'command' && event.status === 'failed' && typeof event.id === 'string' && isPreviewKind(event.kind)) failed(event.id);
      if (event.type === 'presentation' && typeof event.repo === 'string' && typeof event.number === 'number') analyzed(event.repo, event.number);
      if (event.type === 'reconnected') void sweep(wake).catch((error) => log.error('chat: no se pudieron tomar las acciones pendientes', error));
    }) ?? (() => {});
  await sweep(wake);

  return stop;
}
