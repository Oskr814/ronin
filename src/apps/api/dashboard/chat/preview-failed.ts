import { loadRepos } from '@platform/config/repos.js';
import { getCommand } from '@platform/commands/store.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { addMessage, getMessage, openConversation, updateMessage } from '@domains/chat/store.js';
import type { ChatMessage } from '@domains/chat/types.js';
import { missingVarsIn } from '@domains/previews/preview.js';
import { repoGithub } from '@apps/api/dashboard/items/github.js';
import { itemActionFor, type Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { placeOf } from './place.js';
import type { ChatPreviewFailure } from './types.js';
import { seen } from './viewed.js';

// A preview that didn't come up (#1082) says so in its item's conversation.
// It isn't a proposal, so there's no card: a message of ronin's, with why in
// its text (for the history and the agent) and, in its event, the log's last
// lines and who tried again, which the page draws.

export const PREVIEW_FAILED = 'preview-failed';

const KINDS = new Set(['preview', 'preview-update']);

export const isPreviewKind = (kind: unknown): boolean => typeof kind === 'string' && KINDS.has(kind);

type PreviewFailure = ChatPreviewFailure;

export const NOT_A_FAILURE = 'Ese mensaje no es una preview que falló.';

// What the worker wrote (previews/preview/replies.ts, renderPreviewFailed):
// its first line, without the opening, and the log inside its fence.
export function failureFrom(text: string): { why: string; log: string[] } {
  const [first = '', ...rest] = text.split('\n');
  const why = first
    .replace(/^❌\s*/, '')
    .replace(/^No pude (levantar la aplicación|actualizar la preview con el commit nuevo, y quedó abajo):\s*/, '')
    .trim();
  const fenced = /```[^\n]*\n([\s\S]*?)\n?```/.exec(rest.join('\n'));
  const lines = fenced ? fenced[1]!.split('\n') : [];

  return { why: why || 'sin motivo', log: lines.length === 1 && lines[0] === '' ? [] : lines };
}

export const failedText = (update: boolean, why: string) => `${update ? 'La preview no se pudo actualizar y quedó abajo' : 'La preview no levantó'}: ${why}`;

export const previewFailureOf = (m: Pick<ChatMessage, 'event'>): PreviewFailure | null =>
  m.event?.code === PREVIEW_FAILED && m.event.data ? (m.event.data as PreviewFailure) : null;

// The message, once per command: the bus may say it twice. It opens the
// conversation if nobody wrote there yet.
export async function notePreviewFailed(id: string): Promise<void> {
  const db = getDb();
  const command = await getCommand(db, id);
  if (!command || command.status !== 'failed' || !KINDS.has(command.kind) || command.number === null) return;
  const entry = (await loadRepos()).find((e) => e.productRepo === command.repo);
  if (!entry) return;

  const place = placeOf(command.repo, { kind: 'pr', number: command.number }, await repoGithub(entry));
  const conversation = await openConversation(db, command.repo, place);
  const { why, log: lines } = failureFrom(command.error ?? '');
  const missing = missingVarsIn(command.error ?? '');
  const app = typeof command.args.app === 'string' ? command.args.app : undefined;
  const data: PreviewFailure = { command: id, item: place.item, ...(app ? { app } : {}), why, log: lines, ...(missing.length ? { missing } : {}) };

  await addMessage(db, conversation, {
    kind: 'ronin',
    text: failedText(command.kind === 'preview-update', why),
    status: 'done',
    clientId: `${PREVIEW_FAILED}:${id}`,
    event: { code: PREVIEW_FAILED, data },
  });
}

// Volver a intentar, from the message: Levantar la preview as the page asks
// for it (its list, the person's permission), and only once.
export async function retryPreview(person: Person, conversationId: string, n: number, wake?: Wake): Promise<PreviewFailure> {
  const login = person.session.login;
  const found = await seen({ access: person.access, login }, conversationId);
  const message = found ? await getMessage(found.db, conversationId, login, n) : null;
  const failure = message ? previewFailureOf(message) : null;
  if (!found || !failure) throw new DomainError(NOT_A_FAILURE, { status: 404 });
  if (failure.retriedBy) throw new DomainError(`Ya la volvió a intentar ${failure.retriedBy}.`, { status: 409 });

  await itemActionFor(person, failure.item, { action: 'preview', ...(failure.app ? { app: failure.app } : {}) }, wake);
  const retried: PreviewFailure = { ...failure, retriedBy: login };
  await updateMessage(found.db, found.conversation, n, { event: { code: PREVIEW_FAILED, data: retried } });
  log.info(`tablero: ${login} volvió a pedir la preview de ${failure.item} desde el chat`);

  return retried;
}
