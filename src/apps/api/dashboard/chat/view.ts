import type { Db } from '@platform/db/db.js';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { ACCEPTED, MAX_BYTES, MAX_FILES } from '@platform/agents/conversation/attachments.js';
import { repoAgent } from '@platform/agents/repo-agent.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { isCommand } from '@domains/chat/constants.js';
import { skillPlace, skillsFor } from '@domains/chat/skills.js';
import { getSession, lastChoice, listMessages, unreadAmong, unreadFor, workingOn } from '@domains/chat/store.js';
import { listCards, type ChatAction } from '@domains/chat/actions/store.js';
import type { ChatMessage, Conversation, ConversationKind } from '@domains/chat/types.js';
import { chatActionView, type ChatActionView } from './actions/view.js';
import { blockedOf } from './blocked.js';
import { chatModelName, modelsOf } from './models.js';
import { agentsOf, sessionEntry, withKeeps } from './agents.js';
import { handoverTokens } from '@domains/chat/switch.js';
import { marksOfConversation } from '@domains/review/findings/answers.js';
import { shown, withMarks, type Talk } from './talk.js';
import { listedIn, readMessageId, threadTalk, threadView, type ThreadPlace } from './thread.js';
import type { ChatOptions, ChatSessionView, ChatView } from './types.js';

// A conversation as whoever asks sees it: its messages, their own session
// of ronin and what they can choose. One nobody wrote in yet looks the
// same, empty: the page draws both alike.

export interface Viewed {
  conversation: Conversation | null;
  kind: ConversationKind;
  // The repo whose agent answers; null when the person sees none.
  entry: RepoEntry | null;
  branch: string | null;
  // Whether the item is a PR: what's said when it has no open branch.
  change: boolean;
  // Its branch is in a fork: ronin can't write there.
  fork?: boolean;
  // An item's, before anybody wrote: the item and the ones its conversation will be under.
  items?: string[];
  // A spec's or one of its parts' (#1209): the chat is all of theirs.
  thread?: ThreadPlace | null;
}

export function changeOf({ kind, branch, change, fork, thread }: Viewed, canWrite: boolean): ChatOptions['change'] {
  if (!canWrite) return { allowed: false, reason: PERM_REFUSAL.acciones };
  // In the open branch's workshop, as the PR's companion changes it.
  if (branch !== null) return { allowed: true, reason: null };
  if (fork) return { allowed: false, reason: 'Su rama es de un fork.' };
  // In a spec's chat (#1209) a question is answered, and a change is proposed for the part in progress.
  if (thread?.here.state === 'merged') return { allowed: false, reason: 'Esta parte ya se mergeó.' };
  if (kind === 'workspace') return { allowed: false, reason: 'Solo en un issue o en un cambio con rama.' };

  return { allowed: false, reason: change ? 'Su rama ya no está abierta.' : 'Este issue todavía no tiene rama.' };
}

// What the person may ask of their own session: compacting it takes an
// agent that can; a new context, an item's conversation (in a workspace's,
// a new conversation is that).
export function contextOptions({ kind, entry }: Viewed, canWrite: boolean): ChatOptions['context'] {
  return { compact: canWrite && Boolean(repoAgent(entry).compacts), clear: canWrite && kind === 'item' };
}

export async function sessionOf(db: Db, viewed: Viewed, login: string, canWrite: boolean): Promise<ChatSessionView> {
  const { conversation, entry } = viewed;
  const [session, working] = conversation ? await Promise.all([getSession(db, conversation.id, login), workingOn(db, conversation.id, login)]) : [null, null];
  // The workspace's model may be a size (large): by the agent's name, as `options.models` and its process say it.
  const defaults = async () => ({ model: await chatModelName(agentModelFor('chat'), entry), effort: agentEffortFor('chat') });
  const own = await (entry ? withActiveRepo(entry, defaults) : defaults());
  // One of a spec's chat nobody wrote in yet starts with what they chose in the others (#1209).
  const others = viewed.thread?.conversations.map((c) => c.id) ?? [];
  const chosen = session?.model || session?.effort || session?.mode ? session : await lastChoice(db, others, login);
  const measured = session && session.contextUsed !== null && session.contextWindow !== null;

  return {
    // Cambiar unless they chose Preguntar (#1160). Where ronin can't change
    // the branch, or there's none any more, whatever they chose.
    mode: changeOf(viewed, canWrite).allowed ? (chosen?.mode ?? 'change') : 'ask',
    // `entry` is already the one it runs with (sessionEntry, #1302).
    agent: entry?.agentConnectionId ?? null,
    handover: conversation ? await handoverTokens(db, conversation.id, login) : 0,
    model: chosen?.model ?? own.model,
    effort: chosen?.effort ?? own.effort,
    context: measured ? { used: session.contextUsed!, window: session.contextWindow! } : null,
    working,
    waiting: session?.waiting?.text ?? null,
  };
}

// The cards among the page of messages read (#1081): after its first, before `before`.
function cardsAmong(cards: ChatAction[], messages: ChatMessage[], more: boolean, before: number | undefined, login: string): ChatActionView[] {
  const from = more ? messages[0]?.n : undefined;
  const after = (card: ChatAction) => card.messageN ?? Number.MAX_SAFE_INTEGER;

  return cards
    .filter((card) => (from === undefined || after(card) >= from) && (before === undefined || after(card) < before))
    .map((card) => chatActionView(card, login));
}

// What's said in a conversation, as `login` sees it: a page of its messages, and the cards among them.
export type { Talk };

export async function talkOf(db: Db, conversation: Conversation | null, login: string, before?: number): Promise<Talk> {
  if (!conversation) return { messages: [], actions: [], more: false };

  const [{ messages, more }, cards, marked] = await Promise.all([
    listMessages(db, conversation.id, login, { before }),
    listCards(db, conversation.id),
    marksOfConversation(db, conversation.id),
  ]);
  const said = messages.filter((m) => !isCommand(m)).map((m) => shown(conversation.id, m));

  return {
    // What they asked of their session isn't a message: its line says it.
    messages: withMarks(said, marked),
    actions: cardsAmong(cards, messages, more, before, login),
    more,
  };
}

export async function viewOf(db: Db, asked: Viewed, login: string, access: Access, before?: string): Promise<ChatView> {
  // With the agent connection they chose for it (#1302).
  const viewed = { ...asked, entry: await sessionEntry(db, asked.entry, asked.conversation, login) };
  const { conversation, entry } = viewed;
  const thread = viewed.thread ?? null;
  const canWrite = entry !== null && can(access, entry.productRepo, 'acciones');
  const items = [...new Set([...(conversation?.items ?? []), ...(viewed.items ?? []), ...(thread ? [thread.spec.item] : [])])];
  const [talk, unread, frame, [session, models], blocked, agents] = await Promise.all([
    thread ? threadTalk(db, thread, login, readMessageId(before)) : talkOf(db, conversation, login, Number(before) || undefined),
    thread ? unreadAmong(db, listedIn(thread), login) : conversation ? unreadFor(db, conversation.id, login) : false,
    thread && entry ? threadView(db, entry.productRepo, thread, login) : null,
    sessionOf(db, viewed, login, canWrite).then(async (s) => [s, await modelsOf(entry, s.model)] as const),
    viewed.kind === 'item' ? blockedOf(access, entry?.productRepo ?? null, items) : null,
    agentsOf(db, entry).then((all) => withKeeps(db, entry, all, conversation, login)),
  ]);

  return {
    id: conversation?.id ?? null,
    kind: viewed.kind,
    title: conversation?.title ?? null,
    repo: entry?.productRepo ?? null,
    branch: viewed.branch,
    canWrite,
    ...(frame ? { thread: frame } : {}),
    ...talk,
    blocked,
    unread,
    // An entry not read from the database names no connection: the default.
    session: { ...session, agent: session.agent ?? agents.find((a) => a.default)?.id ?? null },
    options: {
      models,
      agents,
      skills: skillsFor(skillPlace(viewed.kind, viewed.branch)),
      context: contextOptions(viewed, canWrite),
      change: changeOf(viewed, canWrite),
      files: { max: MAX_FILES, maxBytes: MAX_BYTES, types: ACCEPTED },
    },
  };
}
