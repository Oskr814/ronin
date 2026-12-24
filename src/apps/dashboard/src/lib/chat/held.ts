import { changed } from '@apps/dashboard/src/shell/state.js';
import type { ChatSent } from '@apps/api/dashboard/chat/types.js';
import { withdrawChat } from './api.js';

// The message just sent, while it can be taken back to edit it (#1356), with
// Esc or its Editar button. How long is the server's to say: ronin doesn't
// read it before. Only the last one, and only on the page that sent it.

interface Held {
  item: string | null;
  // As the page shows it until the conversation is read again.
  clientId: string;
  // Null while it's on its way: it can be asked for already.
  sent: ChatSent | null;
  arrived: Promise<ChatSent>;
  // Back to the box; or why it couldn't.
  restore(): void;
  failed(e: Error): void;
  asked: boolean;
}

let held: Held | null = null;
let timer = 0;

function forget(h: Held): void {
  if (held !== h) return;

  held = null;
  changed();
}

export function hold(h: Pick<Held, 'item' | 'clientId' | 'arrived' | 'restore' | 'failed'>): void {
  const mine: Held = { ...h, sent: null, asked: false };
  held = mine;
  clearTimeout(timer);
  changed();
  mine.arrived.then(
    (sent) => {
      if (held !== mine) return;
      if (!sent.editMs) return forget(mine);

      mine.sent = sent;
      timer = window.setTimeout(() => forget(mine), sent.editMs);
    },
    // It didn't go: the box already has it back.
    () => forget(mine),
  );
}

export const canEdit = (item: string | null): boolean => held !== null && !held.asked && held.item === item;

// Whether it's that message: by the page's id, or by its number once it was read.
export const isHeld = (item: string | null, m: { id: string; n: number }, conversation: string | null): boolean =>
  canEdit(item) && (m.id === held!.clientId || (held!.sent !== null && m.n === held!.sent.n && conversation === held!.sent.conversation));

export async function editSent(item: string | null): Promise<void> {
  const mine = held;
  if (!mine || !canEdit(item)) return;

  mine.asked = true;
  changed();
  try {
    const { conversation, n } = await mine.arrived;
    await withdrawChat(conversation, n);
    mine.restore();
  } catch (e) {
    mine.failed(e as Error);
  } finally {
    forget(mine);
  }
}
