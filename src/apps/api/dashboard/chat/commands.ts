import { DomainError } from '@platform/errors.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { ChatCommand } from '@domains/chat/constants.js';
import { wake } from '@domains/chat/lifecycle.js';
import { addMessage, getSession } from '@domains/chat/store.js';
import { MISSING } from './send.js';
import { contextOptions } from './view.js';
import { seen, viewed, type Viewer } from './viewed.js';

// What a person asks of their own session of ronin from the chat (#1079):
// Compactar and Limpiar. Queued as a message of theirs that only they see,
// after what they already sent; its process does it between two turns
// (domains/chat/commands.ts).

export async function askSession(who: Viewer, id: string, command: ChatCommand): Promise<void> {
  const got = await seen(who, id);
  if (!got) throw new DomainError(MISSING, { status: 404 });

  const { db, conversation } = got;
  const shown = await viewed(who.access, conversation);
  if (!shown.entry || !can(who.access, shown.entry.productRepo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });

  const allowed = contextOptions(shown, true);
  if (command === 'compact' && !allowed.compact) throw new DomainError('El agente de este repositorio no compacta su contexto.', { status: 409 });
  if (command === 'clear' && !allowed.clear)
    throw new DomainError('Solo se limpia el contexto en la conversación de un issue o de un cambio: aquí, empieza una conversación nueva.', { status: 409 });

  const session = await getSession(db, conversation.id, who.login);
  if (command === 'compact' && !session?.agentSession && session?.status !== 'open')
    throw new DomainError('No hay nada que compactar: ronin todavía no tiene contexto en esta sesión.', { status: 409 });

  await addMessage(db, conversation, { kind: 'person', author: who.login, text: '', status: 'queued', mode: 'ask', skill: command, visibleTo: who.login });
  await wake(db, conversation, who.login, shown.branch);
}
