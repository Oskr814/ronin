import { resolve } from 'node:path';
import { CHAT_ACTION_OF, chatActionsFor, isChatAction } from '@platform/actions/catalog/chat.js';
import { ActionRefused, type ActionName } from '@platform/actions/catalog.js';
import { startActionsServer, type ActionsServer } from '@platform/actions/server.js';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ChatOffer } from '../types.js';
import { askChatAction, decidedSince, type ChatAction, type ChatActionSpec } from './store.js';
import { waitChatAction } from './wait.js';

// What a session of the chat asks for with `ronin-act` (#1081, 3.8): each
// call is a row in `chat_actions`, for the API to check against the page's
// list of who wrote the message and do or leave as a card. The session
// never does it itself, and never confirms a card: only the person does,
// from the page. Its server lives as long as the session.

const ACTIONS_BIN_DIR = resolve('bin');

// The commands a session of the chat runs, both in bin/: its actions, and
// git only to read in its folder (#959, bin/ronin-git.mjs says what passes).
export const CHAT_COMMANDS = ['ronin-act', 'ronin-git'];

// tone: keep, an answer to the agent.
export const WAITING = 'Quedó una tarjeta para que la persona confirme. No está hecho: no digas que lo hiciste.';

// tone: keep, an answer to the agent.
export const HELD =
  'Las respuestas esperan a que la persona envíe los cambios: salen entonces, con el commit enviado, y si los descarta no salen. No están publicadas: no digas que respondiste.';

// What the turn answers: the message, who wrote it, and what the page
// offered them when they sent it, each on its item (send.ts in the API).
export interface ChatAsked {
  messageN: number | null;
  by: string;
  offered: readonly ChatOffer[];
  // A spec's session (#1086): the issue's conversation the card goes to,
  // and ronin's answer in the spec that asks.
  conversation?: string;
  spec?: ChatActionSpec;
}

export interface ChatActions {
  server: ActionsServer;
  // The agent's environment, to reach it with `ronin-act`.
  env: Record<string, string>;
  // At the start of each turn: what it answers, or null for nothing to ask.
  asking: (asked: ChatAsked | null) => void;
}

export interface ChatActionsOptions {
  // The chat's; a spec's session has none of its own: each turn says which (ChatAsked).
  conversation?: string;
  repo: string;
  label: string;
  db?: Db;
  // The waits of wait.ts, shorter in the tests.
  wait?: { takeMs?: number; runMs?: number; pollMs?: number };
  fromRun?: (clientPort: number, serverPort: number, root: number) => boolean;
  // What was done at once, as a step of the answer under way.
  onDone?: (step: string) => void;
}

// What has no card is a step of the answer: what it did.
const DONE_STEPS: Record<string, string> = {
  'resolve-thread': 'Resolvió una conversación del código',
  // Without a card: into the person's pending review (#1080).
  'reply-comment': 'Sumó las respuestas a tu revisión pendiente',
  preview: 'Levantó la preview',
  'preview-stop': 'Bajó la preview',
  // With the person's answer (#1085): a card, without one, ends on its click.
  unblock: 'Anotó tu respuesta y retomó el trabajo',
  // The workspace's (#1083): it only reads.
  attention: 'Leyó lo que necesita a alguien',
  // Another item or another repository (#959), with what the person sees.
  'read.item': 'Leyó otro issue o pull request',
  'read.diff': 'Leyó el diff de un pull request',
  'read.file': 'Leyó un archivo de otro repositorio',
};

// page.actions too needs an item to read: the API leaves it when there's one.
const offers = (asked: ChatAsked, name: string) => {
  const id: string = (CHAT_ACTION_OF as Record<string, { action: string } | null>)[name]?.action ?? name;

  return asked.offered.some((o) => o.action === id);
};

// What the agent hears: done, a card waiting, or why not.
function answerOf(action: ChatAction): Record<string, unknown> {
  switch (action.status) {
    case 'done':
      return { status: 'done', done: true, ...(action.result ?? {}) };
    case 'pending':
      return { status: 'waiting', done: false, message: WAITING };
    case 'held':
      // tone: keep, an answer to the agent.
      return { status: 'held', done: false, message: HELD };
    case 'running':
      // tone: keep, an answer to the agent.
      return { status: 'running', done: false, message: 'Sigue en curso: no se sabe todavía si se hizo.' };
    default:
      // tone: keep, an answer to the agent.
      throw new ActionRefused(action.error ?? 'no se hizo');
  }
}

export async function startChatActions(opts: ChatActionsOptions): Promise<ChatActions> {
  const db = opts.db ?? getDb();
  const allowed: ActionName[] = [];
  let asked: ChatAsked | null = null;

  const server = await startActionsServer({
    scope: { threads: [], triggers: [], allowed, chat: true },
    label: opts.label,
    // tone: keep, an answer to the agent.
    checkout: () => Promise.reject(new ActionRefused('sin git: solo lo que ofrece la página')),
    ...(opts.fromRun ? { fromRun: opts.fromRun } : {}),
    execute: async (action) => {
      // tone: keep, an answer to the agent.
      if (!asked || !isChatAction(action.name)) throw new ActionRefused('nadie pidió nada en este turno');
      const id: string = CHAT_ACTION_OF[action.name]?.action ?? action.name;
      const item = asked.offered.find((o) => o.action === id)?.item;
      // tone: keep, an answer to the agent.
      if (!item) throw new ActionRefused(`la página no ofrece "${action.name}" a quien te escribió`);
      const conversation = asked.conversation ?? opts.conversation;
      // tone: keep, an answer to the agent.
      if (!conversation) throw new ActionRefused('esta conversación no tiene dónde dejar la tarjeta');
      const row = await askChatAction(db, {
        conversationId: conversation,
        messageN: asked.messageN,
        repo: opts.repo,
        item,
        name: action.name,
        action: id,
        input: action.input as Record<string, unknown>,
        askedBy: asked.by,
        ...(asked.spec ? { spec: asked.spec } : {}),
      });
      log.info(`[${opts.label}] pidió ${action.name} para ${asked.by} (${row.id})`);

      const ended = await waitChatAction(db, row.id, opts.wait);
      if (ended.status === 'done' && DONE_STEPS[id]) opts.onDone?.(DONE_STEPS[id]);

      return answerOf(ended);
    },
  });

  return {
    server,
    env: { PATH: `${ACTIONS_BIN_DIR}:${process.env.PATH ?? ''}`, RONIN_ACTIONS_URL: server.url, RONIN_ACTIONS_TOKEN: server.token },
    asking: (next) => {
      asked = next;
      // The same array the scope has: only what the page offers who wrote it.
      allowed.splice(0, allowed.length, ...(next ? chatActionsFor(next.offered.map((o) => o.action)).filter((name) => offers(next, name)) : []));
    },
  };
}

// What a card made (#1083), for the agent to name it: «#12 (Cupones)». One
// that failed keeps what it made before (#959).
function madeOf(action: ChatAction): string {
  const created = Array.isArray(action.result?.created) ? (action.result.created as Array<{ ref?: string; title?: string }>) : [];

  return created.length ? `: ${created.map((c) => `${c.ref ?? ''} (${c.title ?? ''})`).join(', ')}` : '';
}

const ENDED: Partial<Record<ChatAction['status'], (a: ChatAction) => string>> = {
  done: (a) => (a.result?.from === 'page' ? `se hizo desde la página${a.decidedBy ? `, por ${a.decidedBy}` : ''}` : `se confirmó y se hizo${madeOf(a)}`),
  failed: (a) => {
    const made = madeOf(a);

    return `se confirmó, pero falló: ${a.error ?? 'sin motivo'}${made ? `. Antes de fallar se hizo${made}` : ''}`;
  },
  cancelled: (a) => (a.error ? `no se hizo: ${a.error}` : 'se canceló: no se hizo'),
  stale: (a) => `quedó sin efecto: ${a.error ?? 'ya no valía'}`,
  replaced: () => 'la reemplazó otra tarjeta',
};

// What the session hears on its next turn (#1081, 3.3): how the cards of
// the conversation ended since `since`. A click doesn't spend a turn. A
// spec's session (#1086), only the cards it left.
export async function chatActionNews(db: Db, conversation: string, since: string, opts: { spec?: string } = {}): Promise<string[]> {
  return (await decidedSince(db, conversation, since, opts)).flatMap((action) => {
    const ended = ENDED[action.status];

    // tone: keep, a line for the agent.
    return ended ? [`La tarjeta «${action.card?.title ?? action.name}» ${ended(action)}.`] : [];
  });
}
