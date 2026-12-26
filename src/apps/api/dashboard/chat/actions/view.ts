import type { ChatAction, ChatActionStatus } from '@domains/chat/actions/store.js';
import type { WorkspaceActionId } from '@platform/actions/catalog/chat.js';
import type { ActionId } from '@apps/api/dashboard/items/types.js';

// A card of the chat (#1081, 3.7), as whoever looks sees it: the page draws
// it among the messages, after the one that asked for it.

export interface ChatActionView {
  id: string;
  action: ActionId | WorkspaceActionId;
  status: Exclude<ChatActionStatus, 'asking'>;
  // «Aprobar el pull request #27», in the words of the item's integration.
  title: string;
  // The page's own label.
  button: string;
  // The card's second button, when it offers two ways (#1467).
  other?: string;
  // What it publishes on the person's behalf, whole.
  text?: { label: string; value: string };
  notes: string[];
  // What whoever asked should know also once it's done (#1198).
  warnings?: string[];
  // The item it's done on, when it isn't the conversation's: its title, linking to its page.
  item?: { id: string; title: string };
  // The variables it asks for (#1162), each with a masked field.
  fields?: string[];
  // How it ended: «Hecho», «Sin hacer», or why it failed.
  outcome?: string;
  url?: string;
  // What it made, to go on there: «Seguir en #12 →» (#1083).
  links?: Array<{ id: string; label: string }>;
  askedBy: string;
  // Only who asked for it confirms it, while it waits.
  canConfirm: boolean;
  // Where it goes among the messages: when, and after which one.
  at: string;
  after: number | null;
  // In a spec's chat (#1209), the conversation that message is in.
  conversation?: string;
  // And the item it's done on: another part's, not the page open.
  on?: string;
  // Asked from the spec (#1086): after that answer of ronin's in the spec's messages.
  spec?: { session: string; after: number };
}

// What the page no longer has: a card of it still kept in `chat_actions`
// with something to press shows closed, and says what does it now.
const RETIRED: Record<string, string> = { 'spec-stop': 'Ya no existe: el spec se detiene al cerrar su issue, desde Acciones.' };

function closedIfRetired(row: ChatAction): ChatAction {
  const why = RETIRED[row.action];

  return why && (row.status === 'pending' || row.status === 'failed') ? { ...row, status: 'cancelled', error: why } : row;
}

function outcomeOf(action: ChatAction): string | undefined {
  switch (action.status) {
    case 'done':
      if (action.result?.from === 'page' && action.decidedBy) return `Lo hizo ${action.decidedBy} desde la página.`;

      return typeof action.result?.said === 'string' ? action.result.said : 'Hecho.';
    case 'cancelled':
      // A held answer whose changes were discarded says why (#1080).
      return action.error ?? 'Sin hacer.';
    case 'held':
      return 'Sale cuando se envíen los cambios.';
    case 'replaced':
      return 'La reemplazó otra tarjeta.';
    case 'running':
      return 'En curso…';
    case 'failed':
    case 'stale':
    case 'refused':
      return action.error ?? 'No se pudo hacer.';
    default:
      return undefined;
  }
}

// «Pedido en la parte 2»: a change that goes on in another part (#1209).
const partAsked = (action: ChatAction) =>
  action.status === 'done' && typeof action.result?.part === 'number' ? `Pedido en la parte ${action.result.part}` : undefined;

function linksOf(created: unknown): Array<{ id: string; label: string }> {
  if (!Array.isArray(created)) return [];

  return created.flatMap((c: { id?: unknown; ref?: unknown }) =>
    typeof c.id === 'string' && typeof c.ref === 'string' ? [{ id: c.id, label: `Seguir en ${c.ref} →` }] : [],
  );
}

export function chatActionView(row: ChatAction, login: string): ChatActionView {
  const action = closedIfRetired(row);
  const card = action.card ?? { title: action.name, button: action.name, notes: [] };
  const outcome = partAsked(action) ?? outcomeOf(action);
  const url = typeof action.result?.url === 'string' && action.result.url ? action.result.url : undefined;
  const links = linksOf(action.result?.created);

  return {
    id: action.id,
    action: action.action as ActionId | WorkspaceActionId,
    status: action.status === 'asking' ? 'running' : action.status,
    title: card.title,
    button: card.button,
    ...(card.other ? { other: card.other.label } : {}),
    ...(card.text ? { text: card.text } : {}),
    notes: card.notes,
    ...(card.warnings?.length ? { warnings: card.warnings } : {}),
    ...(card.item ? { item: card.item } : {}),
    ...(card.fields ? { fields: card.fields } : {}),
    ...(outcome ? { outcome } : {}),
    ...(url ? { url } : {}),
    ...(links.length ? { links } : {}),
    askedBy: action.askedBy,
    canConfirm: action.status === 'pending' && action.askedBy === login,
    at: action.createdAt,
    after: action.messageN,
    ...(action.spec ? { spec: { session: action.spec.session, after: action.spec.n } } : {}),
  };
}
